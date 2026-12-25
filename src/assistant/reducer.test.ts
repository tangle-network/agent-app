import { describe, expect, it } from "vitest";
import { describeProposal } from "./presentation";
import {
  type AssistantState,
  assistantReducer,
  initialAssistantState,
  selectVisibleState,
} from "./reducer";
import type { AssistantStreamEvent, ChatMessage } from "./types";

function send(state: AssistantState, text: string): AssistantState {
  return assistantReducer(state, {
    type: "send",
    messageId: "u1",
    assistantId: "a1",
    text,
  });
}

function stream(
  state: AssistantState,
  event: AssistantStreamEvent,
): AssistantState {
  return assistantReducer(state, { type: "stream", event });
}

describe("a proposed workflow shows its YAML and requires confirmation", () => {
  const yaml = "name: nightly\non:\n  schedule: { cron: '0 3 * * *' }";

  it("parks a workflow proposal awaiting confirmation, exposing the YAML, without running it", () => {
    let s = send(initialAssistantState(), "make a nightly workflow");
    s = stream(s, {
      type: "tool_proposal",
      data: {
        proposalId: "prop_1",
        callId: "call_1",
        name: "create_workflow",
        args: { yaml },
      },
    });
    s = stream(s, {
      type: "done",
      data: { turnId: "R1", status: "completed", proposed: true },
    });

    expect(s.status).toBe("awaiting_confirm");
    expect(s.pendingProposals).toHaveLength(1);

    const view = describeProposal(s.pendingProposals[0]!);
    expect(view.title).toBe("Create workflow");
    expect(view.preview).toEqual({
      label: "Workflow definition",
      content: yaml,
      kind: "workflow",
    });

    // No side effect ran: the only messages are the user's and the (empty,
    // now-dropped) assistant bubble — no "created" status note.
    expect(s.messages.some((m) => m.role === "status")).toBe(false);
    // The empty assistant bubble for a pure-proposal turn is dropped.
    expect(s.messages).toHaveLength(1);
  });

  it("removes the proposal and notes the outcome once confirmed", () => {
    let s = send(initialAssistantState(), "make a workflow");
    s = stream(s, {
      type: "tool_proposal",
      data: {
        proposalId: "prop_1",
        callId: "call_1",
        name: "create_workflow",
        args: { yaml },
      },
    });
    s = stream(s, {
      type: "done",
      data: { turnId: "R1", status: "completed", proposed: true },
    });

    s = assistantReducer(s, {
      type: "proposal_resolved",
      callId: "call_1",
      status: {
        id: "st1",
        role: "status",
        text: 'Created workflow "nightly".',
      },
      error: null,
    });
    expect(s.pendingProposals).toHaveLength(0);
    expect(s.status).toBe("idle");
    expect(s.messages.at(-1)).toEqual({
      id: "st1",
      role: "status",
      text: 'Created workflow "nightly".',
    });
  });

  it("does not double-add a proposal with a repeated callId", () => {
    let s = send(initialAssistantState(), "x");
    const ev: AssistantStreamEvent = {
      type: "tool_proposal",
      data: {
        proposalId: "prop_1",
        callId: "call_1",
        name: "create_workflow",
        args: { yaml },
      },
    };
    s = stream(s, ev);
    s = stream(s, ev);
    expect(s.pendingProposals).toHaveLength(1);
  });

  it("carries connection requirements through to the pending proposal", () => {
    let s = send(initialAssistantState(), "review my PRs");
    s = stream(s, {
      type: "tool_proposal",
      data: {
        proposalId: "prop_1",
        callId: "call_1",
        name: "create_workflow",
        args: { yaml },
        requirements: [{ provider: "github", connected: false }],
      },
    });
    expect(s.pendingProposals[0]?.requirements).toEqual([
      { provider: "github", connected: false },
    ]);
  });

  it("keeps the card and shows the reason on a retryable confirm failure", () => {
    let s = send(initialAssistantState(), "review my PRs");
    s = stream(s, {
      type: "tool_proposal",
      data: {
        proposalId: "prop_1",
        callId: "call_1",
        name: "create_workflow",
        args: { yaml },
        requirements: [{ provider: "github", connected: false }],
      },
    });
    s = stream(s, {
      type: "done",
      data: { turnId: "R1", status: "completed", proposed: true },
    });

    s = assistantReducer(s, {
      type: "proposal_retry_failed",
      callId: "call_1",
      message: "connect github first",
    });
    // The card stays (re-confirmable) with the reason attached, and there's no
    // top-level error banner — the message lives on the card next to Connect.
    expect(s.pendingProposals).toHaveLength(1);
    expect(s.pendingProposals[0]?.retryError).toBe("connect github first");
    expect(s.status).toBe("awaiting_confirm");
    expect(s.error).toBeNull();
  });

  it("does not resurrect awaiting_confirm when no matching proposal remains", () => {
    // Defensive: if the card is already gone (no pending proposals) and the
    // conversation has settled to idle, a stray proposal_retry_failed must NOT
    // force the composer back into awaiting_confirm and wedge it.
    const idle: AssistantState = { ...initialAssistantState(), status: "idle" };
    const s = assistantReducer(idle, {
      type: "proposal_retry_failed",
      callId: "gone",
      message: "connect github first",
    });
    expect(s.pendingProposals).toHaveLength(0);
    expect(s.status).toBe("idle");
  });
});

describe("hydrate replaces the conversation for a new user", () => {
  it("loads the new thread and drops all transient state from the prior user", () => {
    // Build up a dirty mid-conversation state for user A.
    let s = send(initialAssistantState(), "secret from user A");
    s = stream(s, { type: "thread", data: { threadId: "T_A", turnId: "R" } });
    s = stream(s, { type: "delta", data: { text: "private reply" } });
    s = stream(s, {
      type: "tool_proposal",
      data: {
        proposalId: "p",
        callId: "c",
        name: "create_workflow",
        args: { yaml: "name: x" },
      },
    });

    // Switching users hydrates user B's (empty) thread; none of A's data remains.
    const hydrated = assistantReducer(s, {
      type: "hydrate",
      ownerId: "userB",
      threadId: null,
      messages: [],
    });
    expect(hydrated).toEqual({ ...initialAssistantState(), ownerId: "userB" });
    expect(hydrated.messages).toEqual([]);
    expect(hydrated.pendingProposals).toEqual([]);
    expect(hydrated.streamingId).toBeNull();
  });

  it("restores a persisted thread stamped with the incoming user", () => {
    const prior: ChatMessage[] = [
      { id: "u", role: "user", text: "earlier question" },
      { id: "a", role: "assistant", text: "earlier answer" },
    ];
    const s = assistantReducer(initialAssistantState(), {
      type: "hydrate",
      ownerId: "userB",
      threadId: "T_B",
      messages: prior,
    });
    expect(s.ownerId).toBe("userB");
    expect(s.threadId).toBe("T_B");
    expect(s.messages).toEqual(prior);
    expect(s.status).toBe("idle");
  });
});

describe("selectVisibleState masks a foreign owner", () => {
  function ownedState(ownerId: string): AssistantState {
    return assistantReducer(initialAssistantState(), {
      type: "hydrate",
      ownerId,
      threadId: "T",
      messages: [{ id: "m", role: "user", text: "private" }],
    });
  }

  it("returns the state unchanged when the owner matches the current user", () => {
    const s = ownedState("userA");
    expect(selectVisibleState(s, "userA")).toBe(s);
  });

  it("returns a fresh empty state when the owner does not match", () => {
    // The single commit after an auth switch (state still belongs to A, prop is
    // now B) must never expose A's transcript.
    const s = ownedState("userA");
    const visible = selectVisibleState(s, "userB");
    expect(visible).toEqual(initialAssistantState());
    expect(visible.messages).toEqual([]);
    expect(visible.threadId).toBeNull();
  });

  it("masks a signed-in user's state from an anonymous (null) viewer", () => {
    const s = ownedState("userA");
    expect(selectVisibleState(s, null).messages).toEqual([]);
  });

  it("keeps reset's cleared state visible (owner preserved)", () => {
    const reset = assistantReducer(ownedState("userA"), { type: "reset" });
    expect(selectVisibleState(reset, "userA")).toBe(reset);
    expect(reset.ownerId).toBe("userA");
  });
});

describe("proposal_resolved targets the card by callId", () => {
  function withTwoProposals(): AssistantState {
    return {
      ...initialAssistantState(),
      status: "awaiting_confirm",
      pendingProposals: [
        { proposalId: "p1", callId: "c1", name: "create_workflow", args: {} },
        { proposalId: "p2", callId: "c2", name: "revoke_api_key", args: {} },
      ],
    };
  }

  it("removes exactly the card whose callId matches", () => {
    const s = assistantReducer(withTwoProposals(), {
      type: "proposal_resolved",
      callId: "c1",
      status: null,
      error: null,
    });
    expect(s.pendingProposals.map((p) => p.callId)).toEqual(["c2"]);
    expect(s.status).toBe("awaiting_confirm");
  });

  it("resolves to idle once the last card is removed", () => {
    let s = withTwoProposals();
    s = assistantReducer(s, {
      type: "proposal_resolved",
      callId: "c1",
      status: null,
      error: null,
    });
    s = assistantReducer(s, {
      type: "proposal_resolved",
      callId: "c2",
      status: null,
      error: null,
    });
    expect(s.pendingProposals).toEqual([]);
    expect(s.status).toBe("idle");
  });
});

describe("an incomplete turn leaves no confirmable proposal", () => {
  function withBufferedProposal() {
    let s = send(initialAssistantState(), "do a mutating thing");
    s = stream(s, {
      type: "tool_proposal",
      data: {
        proposalId: "p1",
        callId: "c1",
        name: "create_workflow",
        args: { yaml: "name: x" },
      },
    });
    expect(s.pendingProposals).toHaveLength(1);
    return s;
  }

  it("clears the proposal when the stream errors", () => {
    const s = stream(withBufferedProposal(), {
      type: "error",
      data: { code: "STREAM_FAILED", message: "boom" },
    });
    expect(s.pendingProposals).toEqual([]);
    expect(s.status).toBe("idle");
  });

  it("clears the proposal when the user stops the turn", () => {
    const s = assistantReducer(withBufferedProposal(), { type: "stopped" });
    expect(s.pendingProposals).toEqual([]);
  });

  it("clears the proposal on a network stream failure", () => {
    const s = assistantReducer(withBufferedProposal(), {
      type: "stream_failed",
      error: { code: "NETWORK", message: "lost" },
    });
    expect(s.pendingProposals).toEqual([]);
  });

  it("keeps the proposal when the turn completes cleanly", () => {
    const s = stream(withBufferedProposal(), {
      type: "done",
      data: { turnId: "R1", status: "completed", proposed: true },
    });
    expect(s.pendingProposals).toHaveLength(1);
    expect(s.status).toBe("awaiting_confirm");
  });
});
