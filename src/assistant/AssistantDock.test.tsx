// @vitest-environment jsdom
/**
 * Dock-level behavior the panel's own tests cannot cover: the composer's model
 * picker opens INSIDE the docked panel, Escape unwinds one layer at a time (an
 * open composer popover first, the panel second), and the panel toggle and
 * its ⌘E / Ctrl+E shortcut open and close the panel. The test viewport is wide
 * enough for the docked layout, except where a test narrows it to a phone. The
 * refused-send tests run the real client over a stubbed `fetch`.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactNode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("AssistantDock", () => {
  it("opens the composer model picker inside the panel and applies a selection", async () => {
    renderOpenDock();
    await screen.findByRole("complementary", { name: "Assistant" });

    const trigger = await screen.findByRole("button", { name: /Claude Sonnet/ });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(
      await screen.findByPlaceholderText("Find a model"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitemradio", { name: /GPT-5/ }));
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
    fireEvent.keyDown(trigger, { key: "Enter" });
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
  const sent = (): Array<{ message: string; turnKey: string }> =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith("/chat"))
      .map(([, init]) => JSON.parse(String(init?.body)));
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

    /** Leaving the site runs no React cleanup, so put back what unmounting
     *  removed, then load the page again as `userId`. */
    function comeBack(unmount: () => void, userId = "u1") {
      const left = stored();
      unmount();
      for (const [key, value] of left) window.sessionStorage.setItem(key, value);
      return render(dock({ userId, balanceUsd: 5 }));
    }

    async function refusedThenPay() {
      const view = render(dock({ navigate: () => {} }));
      open();
      type(words);
      send();
      refuse();
      await waitFor(() => expect(box().value).toBe(words));
      expect(stored()).toEqual([]);
      addCredits();
      return view;
    }

    it("puts the words back in the box, and keeps no copy", async () => {
      const { unmount } = await refusedThenPay();
      expect(stored()).toHaveLength(1);
      expect(stored()[0]![0]).toContain("u1");
      comeBack(unmount);
      expect(stored()).toEqual([]);
      open();
      expect(box().value).toBe(words);
      // The refused turn may be stored on the server: the words keep its key.
      send();
      const [before, after] = sent().map((body) => body.turnKey);
      expect(after).toBe(before);
    });

    it("keeps words typed before any send", () => {
      const { unmount } = render(dock({ balanceUsd: 0, navigate: () => {} }));
      open();
      type(words);
      expect(stored()).toEqual([]);
      addCredits();
      comeBack(unmount);
      open();
      expect(box().value).toBe(words);
    });

    it("shows them to nobody else", async () => {
      const { unmount } = await refusedThenPay();
      comeBack(unmount, "u2");
      expect(stored()).toEqual([]);
      open();
      expect(box().value).toBe("");
    });

    it("ignores a copy older than an hour", async () => {
      const { unmount } = await refusedThenPay();
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61 * 60 * 1000);
      comeBack(unmount);
      clock.mockRestore();
      open();
      expect(box().value).toBe("");
      expect(stored()).toEqual([]);
    });

    it("deletes the copy when a send is accepted, on sign-out, and when the user changes", async () => {
      const { rerender } = await refusedThenPay();
      send();
      expect(stored()).toHaveLength(1);
      accept();
      await waitFor(() => expect(stored()).toEqual([]));
      for (const userId of [null, "u2"]) {
        rerender(dock({ balanceUsd: 0, navigate: () => {} }));
        type(words);
        addCredits();
        expect(stored()).toHaveLength(1);
        rerender(dock({ userId }));
        expect(stored()).toEqual([]);
      }
    });

    it("waits for the session before deciding whose words they are", async () => {
      const { unmount } = await refusedThenPay();
      const left = stored();
      unmount();
      for (const [key, value] of left) window.sessionStorage.setItem(key, value);
      const { rerender } = render(dock({ userId: null }));
      rerender(dock());
      open();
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
