// @vitest-environment jsdom
/**
 * Dock-level behavior the panel's own tests cannot cover: the composer's model
 * picker opens INSIDE the docked panel, Escape unwinds one layer at a time (an
 * open composer popover first, the panel second), and the panel toggle and
 * its ⌘E / Ctrl+E shortcut open and close the panel. The test viewport is wide
 * enough for the docked layout, except where a test narrows it to a phone. The
 * refused-send tests run the real client over a stubbed `fetch`.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  function refuse() {
    answer(
      Response.json(
        {
          success: false,
          error: { code: "INSUFFICIENT_BALANCE", message: "No credit" },
        },
        { status: 402 },
      ),
    );
  }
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
    const chats = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith("/chat"));
    expect(
      chats.map(([, init]) => JSON.parse(String(init?.body)).message),
    ).toEqual([words, words]);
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

  it("never shows one person's unsent words to the next", async () => {
    const { rerender } = render(dock());
    open();
    type(words);
    rerender(dock({ userId: "u2" }));
    expect(box().value).toBe("");
  });
});
