// @vitest-environment jsdom
/**
 * Dock-level behavior the panel's own tests cannot cover: the composer's model
 * picker opens INSIDE the docked panel, Escape unwinds one layer at a time (an
 * open composer popover first, the panel second), and the panel toggle and
 * its ⌘E / Ctrl+E shortcut open and close the panel. The test viewport is wide
 * enough for the docked layout, except where a test narrows it to a phone. The
 * refused-send tests run the real client over a stubbed `fetch`.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactNode, useEffect } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantDock, type AssistantDockProps } from "./AssistantDock";
import { type AssistantClient, createAssistantClient } from "./client";
import { AssistantClientProvider } from "./client-context";
import {
  AssistantLauncherProvider,
  useAssistantLauncher,
} from "./launcher";

/** A fully-stubbed transport: the panel's mount-time model fetch resolves from
 *  a fixed catalog; no streaming is exercised here. */
const client: AssistantClient = {
  async fetchModels() {
    return {
      ok: true,
      data: {
        default: "anthropic/claude-sonnet",
        models: [
          { slug: "anthropic/claude-sonnet", label: "Claude Sonnet" },
          { slug: "openai/gpt-5", label: "GPT-5" },
        ],
      },
    };
  },
  async fetchThreads() {
    return [];
  },
  async fetchThreadHistory() {
    return { status: "gone" };
  },
  async streamChat() {},
  async confirmProposal() {
    return { ok: true, output: {} };
  },
};

/** Opens the drawer once on mount — the same helper the dock stories use. */
function OpenOnMount({ children }: { children: ReactNode }) {
  const { openAssistant } = useAssistantLauncher();
  useEffect(() => {
    openAssistant();
  }, [openAssistant]);
  return <>{children}</>;
}

function renderOpenDock() {
  return render(
    <AssistantClientProvider client={client}>
      <AssistantLauncherProvider>
        <OpenOnMount>
          <AssistantDock userId="u1" />
        </OpenOnMount>
      </AssistantLauncherProvider>
    </AssistantClientProvider>,
  );
}

beforeEach(() => {
  // A model choice persists per user; clear it so each test starts on the
  // server-default trigger label.
  window.localStorage.clear();
  window.sessionStorage.clear();
});

// These tests are about the panel itself, so its code is loaded before them.
// tests/browser/assistant-opens-at-once.mjs covers the moment it is on its way.
beforeAll(async () => {
  renderOpenDock();
  await screen.findByRole("button", { name: /Claude Sonnet/ }, { timeout: 30_000 });
  cleanup();
}, 40_000);

describe("AssistantDock", () => {
  it("opens the composer model picker inside the panel and applies a selection", async () => {
    renderOpenDock();
    await screen.findByRole("complementary", { name: "Assistant" });

    const trigger = await screen.findByRole("button", { name: /Claude Sonnet/ });
    fireEvent.click(trigger);
    expect(
      await screen.findByPlaceholderText("Find a model"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: /GPT-5/ }));
    await waitFor(() =>
      expect(screen.queryByPlaceholderText("Find a model")).toBeNull(),
    );
    // The trigger now shows the picked model.
    expect(screen.getByRole("button", { name: /GPT-5/ })).toBeTruthy();
  });

  it("unwinds Escape one layer at a time: popover first, panel second", async () => {
    renderOpenDock();
    await screen.findByRole("complementary", { name: "Assistant" });

    const trigger = await screen.findByRole("button", { name: /Claude Sonnet/ });
    fireEvent.click(trigger);
    expect(
      await screen.findByPlaceholderText("Find a model"),
    ).toBeTruthy();

    // First Escape belongs to the popover: it closes; the panel stays open.
    fireEvent.keyDown(screen.getByPlaceholderText("Find a model"), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByPlaceholderText("Find a model")).toBeNull(),
    );
    const panel = screen.getByRole("complementary", { name: "Assistant" });

    // The next Escape from inside the panel, with no popover open, closes it.
    fireEvent.keyDown(screen.getByLabelText("Message input"), {
      key: "Escape",
    });
    await waitFor(() => expect(panel.isConnected).toBe(false));
  });

  it("opens and closes from the toggle and the ⌘E shortcut, outside text fields", async () => {
    render(
      <AssistantClientProvider client={client}>
        <AssistantLauncherProvider userId="u1">
          <AssistantDock userId="u1" />
        </AssistantLauncherProvider>
      </AssistantClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open assistant" }));
    await screen.findByRole("complementary", { name: "Assistant" });
    // Typing ⌘E inside the composer stays with the composer.
    fireEvent.keyDown(screen.getByLabelText("Message input"), {
      key: "e",
      metaKey: true,
    });
    expect(screen.getByRole("complementary", { name: "Assistant" })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "e", metaKey: true });
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Assistant" })).toBeNull(),
    );
    fireEvent.keyDown(document.body, { key: "e", ctrlKey: true });
    await screen.findByRole("complementary", { name: "Assistant" });
    fireEvent.click(screen.getByRole("button", { name: "Close assistant" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open assistant" })).toBeTruthy(),
    );
  });
});

describe("AssistantDock when a send is refused for credit", () => {
  const words = "Every Monday, read the signup sheet\nand post the count to Slack";
  const wide = window.innerWidth;
  let answer: (response: Response) => void;

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/chat")
          ? new Promise<Response>((resolve) => {
              answer = resolve;
            })
          : new Response("{}", { status: 503 }),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.innerWidth = wide;
  });

  function refuse(code = "INSUFFICIENT_BALANCE") {
    answer(
      Response.json(
        { success: false, error: { code, message: "No credit" } },
        { status: 402 },
      ),
    );
  }
  const accept = () =>
    answer(
      new Response(
        'event: thread\ndata: {"threadId":"t1","turnId":"r1"}\n\nevent: done\ndata: {"turnId":"r1","status":"completed"}\n\n',
      ),
    );
  const sent = (): Array<{ message: string; turnKey: string; threadId?: string }> =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith("/chat"))
      .map(([, init]) => JSON.parse(String(init?.body)));
  const lead = "Let me look at your workflows.";
  /** A reply that begins, then stops because credit ran out. */
  const runOut = () =>
    answer(
      new Response(
        `event: thread\ndata: {"threadId":"t1","turnId":"r1"}\n\nevent: delta\ndata: {"text":"${lead}"}\n\nevent: error\ndata: {"code":"INSUFFICIENT_BALANCE","message":"No credit"}\n\n`,
      ),
    );
  const live = createAssistantClient({ baseUrl: "/api/v1/assistant" });
  const dock = (props: Partial<AssistantDockProps> = {}) => (
    <AssistantClientProvider client={live}>
      <AssistantLauncherProvider>
        <AssistantDock userId="u1" {...props} />
      </AssistantLauncherProvider>
    </AssistantClientProvider>
  );
  const box = () =>
    screen.getByLabelText("Message input") as HTMLTextAreaElement;
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Open assistant" }));
  const type = (text: string) =>
    fireEvent.change(box(), { target: { value: text } });
  const send = () => fireEvent.keyDown(box(), { key: "Enter" });

  it("puts every word back in the box and says what is needed", async () => {
    render(dock());
    open();
    type(words);
    send();
    expect(box().value).toBe("");
    refuse();
    await waitFor(() => expect(box().value).toBe(words));
    expect(screen.getByRole("alert").textContent).toBe(
      "The assistant needs credit on this account.",
    );
    // The message never reached the thread, so the transcript is still empty.
    expect(screen.getByText("What should the assistant do?")).toBeTruthy();
    // Sending again sends the same words.
    send();
    expect(sent().map((body) => body.message)).toEqual([words, words]);
  });

  it("keeps one turn for the same words, and starts another for new ones", async () => {
    render(dock());
    open();
    type(words);
    send();
    refuse("ROUTER_ERROR");
    await waitFor(() => expect(box().value).toBe(words));
    send();
    refuse("ROUTER_ERROR");
    await waitFor(() => expect(box().value).toBe(words));
    type(`${words} please`);
    send();
    const [first, again, edited] = sent().map((body) => body.turnKey);
    expect(again).toBe(first);
    expect(edited).not.toBe(first);
  });

  it("drops a turn key the server will not take again", async () => {
    render(dock());
    open();
    type(words);
    send();
    refuse("TURN_KEY_THREAD_MISMATCH");
    await waitFor(() => expect(box().value).toBe(words));
    send();
    const [first, again] = sent().map((body) => body.turnKey);
    expect(again).not.toBe(first);
  });

  it("puts them back when credit runs out part way, and runs that turn again", async () => {
    render(dock());
    open();
    type(words);
    send();
    runOut();
    await waitFor(() => expect(box().value).toBe(words));
    // What there is of the reply can still be read.
    expect(screen.getByText(lead)).toBeTruthy();
    send();
    const [first, again] = sent();
    expect(again).toMatchObject({ turnKey: first!.turnKey, threadId: "t1" });
    // The turn is on the server once, and on the page once.
    expect(document.body.textContent!.split("Every Monday")).toHaveLength(2);
    accept();
    await waitFor(() => expect(screen.queryByText(lead)).toBeNull());
  });

  it("keeps what was typed while the send was in flight", async () => {
    render(dock());
    open();
    type(words);
    send();
    type("and the total");
    refuse();
    await waitFor(() => expect(box().value).toBe(`${words}\n\nand the total`));
  });

  it("on a phone, Add credits shows the page and the words wait for the next open", async () => {
    window.innerWidth = 390;
    const navigate = vi.fn();
    render(dock({ navigate }));
    open();
    type(words);
    send();
    refuse();
    await waitFor(() => expect(box().value).toBe(words));
    type(`${words} please`);
    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
    expect(navigate).toHaveBeenCalledWith("/app/billing");
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
    open();
    expect(box().value).toBe(`${words} please`);
  });

  describe("and the person leaves the site to pay", () => {
    const addCredits = () =>
      fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
    const stored = () => Object.entries({ ...window.sessionStorage });
    const leave = () => fireEvent(window, new Event("pagehide"));

    /** Leaving the site runs no React cleanup, so put back what unmounting
     *  removed, then load the page again. */
    function comeBack(
      unmount: () => void,
      props: Partial<AssistantDockProps> = { balanceUsd: 5 },
    ) {
      leave();
      const left = stored();
      unmount();
      for (const [key, value] of left) window.sessionStorage.setItem(key, value);
      const view = render(dock(props));
      open();
      return view;
    }

    async function refusedThenPay(stop: () => void = refuse) {
      const view = render(dock({ navigate: () => {} }));
      open();
      type(words);
      send();
      stop();
      await waitFor(() => expect(box().value).toBe(words));
      leave();
      expect(stored()).toEqual([]);
      addCredits();
      return view;
    }

    it("puts the words back in the box, and keeps a copy only while away", async () => {
      const { unmount } = await refusedThenPay();
      expect(stored()).toEqual([]);
      leave();
      expect(stored()).toHaveLength(1);
      expect(stored()[0]![0]).toContain("u1");
      comeBack(unmount);
      expect(stored()).toEqual([]);
      expect(box().value).toBe(words);
      // The refused turn may be stored on the server: the words keep its key.
      send();
      const [before, after] = sent().map((body) => body.turnKey);
      expect(after).toBe(before);
    });

    it("runs a turn again that credit cut short", async () => {
      const { unmount } = await refusedThenPay(runOut);
      comeBack(unmount);
      expect(box().value).toBe(words);
      send();
      const [first, again] = sent();
      expect(again).toMatchObject({ turnKey: first!.turnKey, threadId: "t1" });
    });

    it("keeps them through a cancelled checkout and a second payment", async () => {
      const { unmount } = await refusedThenPay();
      const cancelled = comeBack(unmount, { balanceUsd: 0 });
      expect(box().value).toBe(words);
      type(`${words} please`);
      comeBack(cancelled.unmount);
      expect(box().value).toBe(`${words} please`);
    });

    it("keeps words typed after pressing Add credits, on that trip or the next", () => {
      const { unmount } = render(dock({ balanceUsd: 0, navigate: () => {} }));
      open();
      addCredits();
      const cancelled = comeBack(unmount, { balanceUsd: 0 });
      expect(box().value).toBe("");
      type(words);
      comeBack(cancelled.unmount);
      expect(box().value).toBe(words);
    });

    it("stops keeping them once a message is answered", async () => {
      const { unmount } = await refusedThenPay();
      send();
      accept();
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: /stop/i })).toBeNull(),
      );
      type("Something else");
      comeBack(unmount);
      expect(box().value).toBe("");
    });

    it("deletes the copy when the back button shows the same page again", async () => {
      await refusedThenPay();
      leave();
      fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
      expect(stored()).toEqual([]);
      expect(box().value).toBe(words);
    });

    it("shows them to nobody else", async () => {
      const { unmount } = await refusedThenPay();
      comeBack(unmount, { userId: "u2" });
      expect(stored()).toEqual([]);
      expect(box().value).toBe("");
    });

    it("ignores a copy older than an hour", async () => {
      const { unmount } = await refusedThenPay();
      leave();
      const old = stored();
      unmount();
      for (const [key, value] of old) window.sessionStorage.setItem(key, value);
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61 * 60 * 1000);
      render(dock());
      open();
      clock.mockRestore();
      expect(box().value).toBe("");
      expect(stored()).toEqual([]);
    });

    it("deletes the copy on sign-out and when the user changes, and keeps no more", () => {
      const { rerender } = render(dock());
      open();
      for (const userId of [null, "u2"]) {
        rerender(dock({ balanceUsd: 0, navigate: () => {} }));
        type(words);
        addCredits();
        leave();
        expect(stored()).toHaveLength(1);
        rerender(dock({ userId }));
        expect(stored()).toEqual([]);
        leave();
        expect(stored()).toEqual([]);
      }
    });

    it("waits for the session before deciding whose words they are", async () => {
      const { unmount } = await refusedThenPay();
      const { rerender } = comeBack(unmount, { userId: null });
      rerender(dock());
      expect(box().value).toBe(words);
    });

    it("carries on when the browser refuses storage", async () => {
      const blocked = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(() => {
          throw new DOMException("blocked", "SecurityError");
        });
      const navigate = vi.fn();
      render(dock({ balanceUsd: 0, navigate }));
      open();
      type(words);
      addCredits();
      leave();
      blocked.mockRestore();
      expect(navigate).toHaveBeenCalledWith("/app/billing");
      expect(box().value).toBe(words);
    });
  });

  describe("and credit arrives", () => {
    const needsCredit = "The assistant needs credit on this account.";
    async function refused(props: Partial<AssistantDockProps>) {
      const view = render(dock(props));
      open();
      type(words);
      send();
      refuse();
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toBe(needsCredit),
      );
      return view;
    }

    it("drops the notice when the page reads a balance above zero", async () => {
      const { rerender } = await refused({ balanceUsd: 0 });
      rerender(dock({ balanceUsd: 5 }));
      expect(screen.queryByText(needsCredit)).toBeNull();
      expect(box().value).toBe(words);
    });

    it("reads the balance on returning to the tab, only while it asks for credit", async () => {
      // The page still holds the figure from before it was spent, so only the
      // reading itself can say that credit arrived.
      const refreshBalance = vi
        .fn<() => Promise<number | null>>()
        .mockResolvedValueOnce(0)
        .mockRejectedValueOnce(new Error("unreadable"))
        .mockResolvedValueOnce(5);
      const { rerender } = render(dock({ balanceUsd: 5, refreshBalance }));
      fireEvent.focus(window);
      expect(refreshBalance).not.toHaveBeenCalled();
      open();
      type(words);
      send();
      refuse();
      // The words return after the notice is up and listening.
      await waitFor(() => expect(box().value).toBe(words));
      for (const reads of [1, 2]) {
        await act(async () => {
          fireEvent.focus(window);
        });
        expect(refreshBalance).toHaveBeenCalledTimes(reads);
        expect(screen.getByRole("alert").textContent).toBe(needsCredit);
      }
      await act(async () => {
        fireEvent.focus(window);
        fireEvent(document, new Event("visibilitychange"));
      });
      expect(refreshBalance).toHaveBeenCalledTimes(3);
      expect(screen.queryByText(needsCredit)).toBeNull();
      expect(box().value).toBe(words);
      rerender(dock({ balanceUsd: 5, refreshBalance }));
      fireEvent.focus(window);
      expect(refreshBalance).toHaveBeenCalledTimes(3);
    });

    it("shows the balance it read, when the page's own figure stays the same", async () => {
      render(dock({ balanceUsd: 0, refreshBalance: async () => 5 }));
      open();
      expect(screen.getByText(needsCredit)).toBeTruthy();
      await act(async () => {
        fireEvent.focus(window);
      });
      expect(screen.queryByText(needsCredit)).toBeNull();
      const shown = () => screen.getByLabelText("Your credit balance").textContent;
      expect(shown()).toContain("5.00");
      fireEvent.click(screen.getByRole("button", { name: "New chat" }));
      expect(shown()).toContain("5.00");
    });

    it("drops the notice from the turn that spent it all", async () => {
      const { rerender } = render(dock({ balanceUsd: 0.4 }));
      open();
      type(words);
      send();
      answer(
        new Response(
          'event: thread\ndata: {"threadId":"t1","turnId":"r1"}\n\nevent: usage\ndata: {"balanceUsd":0,"costUsd":0.4}\n\nevent: done\ndata: {"turnId":"r1","status":"completed"}\n\n',
        ),
      );
      await screen.findByText(needsCredit);
      rerender(dock({ balanceUsd: 5.4 }));
      expect(screen.queryByText(needsCredit)).toBeNull();
    });
  });

  it("puts prepared text below the person's words, never over them", async () => {
    function PageButton() {
      const { openAssistant } = useAssistantLauncher();
      return (
        <button type="button" onClick={() => openAssistant("Build a workflow that ")}>
          From the page
        </button>
      );
    }
    render(
      <AssistantClientProvider client={live}>
        <AssistantLauncherProvider>
          <PageButton />
          <AssistantDock userId="u1" />
        </AssistantLauncherProvider>
      </AssistantClientProvider>,
    );
    const page = () =>
      fireEvent.click(screen.getByRole("button", { name: "From the page" }));
    const starter = () =>
      fireEvent.click(screen.getByRole("button", { name: /^Check usage/ }));
    const usage = "What did my workflows cost this week?";
    // Prepared text nobody has touched gives way to the next.
    page();
    expect(box().value).toBe("Build a workflow that ");
    starter();
    expect(box().value).toBe(usage);
    type(words);
    starter();
    expect(box().value).toBe(`${words}\n\n${usage}`);
    type("");
    // Refused while the panel is closed, then opened from the page's button.
    type(words);
    send();
    fireEvent.keyDown(box(), { key: "Escape" });
    refuse();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    page();
    expect(box().value).toBe(`${words}\n\nBuild a workflow that `);
  });

  it("never shows one person's unsent words to the next", async () => {
    const { rerender } = render(dock());
    open();
    type(words);
    rerender(dock({ userId: "u2" }));
    expect(box().value).toBe("");
  });
});
