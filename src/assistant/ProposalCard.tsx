/**
 * Confirmation card for a mutating action the assistant proposed (create a
 * workflow, author a workflow + skills, run a workflow, manage a key, …). Shows
 * the action heading, its scalar fields, any new skills, a body preview (a
 * workflow renders as a node graph via the injected `renderGraph`, with a YAML
 * toggle; other bodies render verbatim), the integration requirements with a
 * connect affordance, and Confirm/Cancel.
 *
 * The body preview's graph is injected so this card — in the always-loaded
 * `./assistant` entry — doesn't pull the graph's `@xyflow/react` dependency; the
 * host wires `renderGraph` from `./workflows`. Navigation and the integration
 * provider icons (`renderProviderIcon`, from the host's integrations catalog)
 * are injected too.
 */

import { type ReactNode, useEffect, useRef, useState } from "react";
import { ProviderIcon } from "@tangle-network/sandbox-ui/integrations";
import { describeProposal } from "./presentation";
import { providerLabel } from "./provider-label";
import type {
  ConnectionRequirement,
  ConnectionRequirementKind,
  PendingProposal,
} from "./types";

/** Section labels ("New skills", "Workflow definition", "Integrations") share one
 *  eyebrow recipe — small, capped, tracked, muted — so the card's sections read
 *  as one system instead of three ad-hoc sizes. */
const EYEBROW_CLASS =
  "text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground";

export interface ProposalCardProps {
  proposal: PendingProposal;
  /** True while this proposal's confirmation is in flight (disables the buttons). */
  confirming: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Host navigation for connect targets / the integrations page. */
  navigate?: (path: string) => void;
  /** In-place connect handler for a requirement. When provided, a requirement's
   *  connect affordance calls this (showing a busy state) instead of navigating
   *  to `connectUrl`/the integrations page — the host runs its own connect flow
   *  and the card flips the requirement to connected on success. Host-agnostic;
   *  wired by the panel from {@link UseAssistantChatOptions.onConnectRequirement}. */
  onConnect?: (requirement: ConnectionRequirement) => void | Promise<void>;
  /** Render the workflow YAML as a node graph (the `./workflows` WorkflowGraph).
   *  When absent, the YAML is shown as text. */
  renderGraph?: (yaml: string) => ReactNode;
  /** Render the brand icon for an integration requirement's provider. The host
   *  owns the provider→icon mapping (its integrations catalog); when absent, or
   *  when it returns a nullish node for a provider it doesn't recognize, the row
   *  falls back to the shared sandbox-ui {@link ProviderIcon} mark (the same
   *  brand resolution the integrations catalog uses). */
  renderProviderIcon?: (provider: string) => ReactNode;
}

export function ProposalCard({
  proposal,
  confirming,
  onConfirm,
  onCancel,
  navigate,
  onConnect,
  renderGraph,
  renderProviderIcon,
}: ProposalCardProps) {
  const view = describeProposal(proposal);
  const [tab, setTab] = useState<"graph" | "yaml">("graph");
  // A destructive action takes two clicks. `asked` is set by the first.
  const [asked, setAsked] = useState(false);
  // The second question makes the card taller, which would push its answers
  // behind the message box.
  const answersRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked) answersRef.current?.scrollIntoView({ block: "nearest" });
  }, [asked]);
  const confirmLabel = view.confirmLabel ?? "Confirm";
  const isWorkflow = view.preview?.kind === "workflow";
  const showGraph = isWorkflow && !!renderGraph;
  // Held once so each row can be told what it waits on: whether a requirement is
  // blocked is a question about the WHOLE list, which no row can answer alone.
  const requirements = proposal.requirements ?? [];

  return (
    <div className="rounded-lg border border-primary/40 bg-card p-3 text-sm">
      <p className="font-semibold text-base text-foreground">{view.title}</p>

      {view.fields.length > 0 && (
        // Values wrap: what is being approved is never cut short.
        <dl className="mt-2 space-y-1">
          {view.fields.map((f) => (
            <div
              key={f.label}
              className="grid grid-cols-[fit-content(45%)_1fr] gap-x-3"
            >
              <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">
                {f.label}
              </dt>
              <dd className="min-w-0 text-foreground [overflow-wrap:anywhere]">
                {f.before && (
                  <>
                    <span className="sr-only">from </span>
                    <span className="text-muted-foreground">{f.before}</span>
                    <span aria-hidden="true"> → </span>
                    <span className="sr-only"> to </span>
                  </>
                )}
                {f.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {view.skills && view.skills.length > 0 && (
        <div className="mt-2">
          <p className={EYEBROW_CLASS}>New skills</p>
          <ul className="mt-1 space-y-0.5">
            {view.skills.map((s) => (
              <li key={s.name} className="text-foreground text-xs">
                <span className="font-medium">{s.name}</span>
                {s.description ? (
                  <span className="text-muted-foreground"> — {s.description}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      {view.preview && (
        <div className="mt-2">
          <div className="flex items-center justify-between">
            <p className={EYEBROW_CLASS}>{view.preview.label}</p>
            {showGraph && (
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setTab("graph")}
                  aria-pressed={tab === "graph"}
                  className={
                    tab === "graph"
                      ? "font-medium text-foreground underline decoration-primary underline-offset-4"
                      : "text-muted-foreground hover:text-foreground"
                  }
                >
                  Graph
                </button>
                <button
                  type="button"
                  onClick={() => setTab("yaml")}
                  aria-pressed={tab === "yaml"}
                  className={
                    tab === "yaml"
                      ? "font-medium text-foreground underline decoration-primary underline-offset-4"
                      : "text-muted-foreground hover:text-foreground"
                  }
                >
                  YAML
                </button>
              </div>
            )}
          </div>
          {showGraph && tab === "graph" ? (
            <div className="mt-1 h-64 overflow-hidden rounded border border-border">
              {renderGraph?.(view.preview.content)}
            </div>
          ) : (
            // max-h fits a whole number of lines at text-xs' 16px leading —
            // 1px border + 8px top padding, 12 lines = 202px — so the scroll
            // cut lands on a line boundary, never mid-glyph.
            <pre className="mt-1 max-h-[202px] overflow-auto rounded border border-border bg-secondary p-2 font-mono text-xs tabular-nums">
              <code>{view.preview.content}</code>
            </pre>
          )}
        </div>
      )}

      {requirements.length > 0 && (
        <div className="mt-3 rounded border border-border p-2">
          <p className={EYEBROW_CLASS}>Integrations</p>
          <ul className="mt-1 space-y-1">
            {requirements.map((r) => (
              <RequirementRow
                key={`${r.provider}-${requirementKind(r)}`}
                req={r}
                blockedBy={blockingPrerequisite(r, requirements)}
                navigate={navigate}
                onConnect={onConnect}
                renderProviderIcon={renderProviderIcon}
              />
            ))}
          </ul>
          <p className="mt-1 text-muted-foreground text-xs">
            Connect the items above, then confirm.
          </p>
        </div>
      )}

      {proposal.retryError && (
        <p role="alert" className="mt-2 text-destructive text-xs">
          {proposal.retryError}
        </p>
      )}

      {asked && (
        <p role="alert" className="mt-3 font-medium text-foreground">
          This can't be undone.
        </p>
      )}

      <div ref={answersRef} className="mt-3 flex scroll-mb-6 gap-2">
        <button
          type="button"
          onClick={(e) => {
            if (view.destructive && !asked) {
              setAsked(true);
              return;
            }
            // The second half of a double-click is not a second answer.
            if (view.destructive && e.detail > 1) return;
            onConfirm();
          }}
          // Nor is Enter held down, which presses the button again and again.
          onKeyDown={(e) => {
            if (e.repeat) e.preventDefault();
          }}
          disabled={confirming || !proposal.proposalId}
          className={`rounded-md px-3 py-1.5 font-medium text-sm disabled:opacity-50 ${
            view.destructive
              ? "bg-destructive text-destructive-foreground"
              : "bg-primary text-primary-foreground"
          }`}
        >
          {confirming
            ? "Working…"
            : asked
              ? `Yes, ${confirmLabel.charAt(0).toLowerCase()}${confirmLabel.slice(1)}`
              : confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={confirming}
          className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground text-sm disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function openConnect(target: string, navigate?: (path: string) => void) {
  // Protocol-relative URLs (//host) inherit the page scheme and point off-site —
  // never a legitimate connect target, so reject outright.
  if (target.startsWith("//")) return;
  // Canonicalize before the scheme check so it can't be smuggled past with
  // leading whitespace or an embedded tab/newline that browsers strip (a regex
  // guard misses those). Only http(s) may EVER navigate — via window.open OR
  // window.location.assign — which closes the `javascript:`/`data:` XSS vector.
  let url: URL;
  try {
    url = new URL(target, window.location.origin);
  } catch {
    return;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  // A bare relative path (no scheme) is in-app navigation → host router; an
  // absolute http(s) URL is an external link → new tab.
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    window.open(url.href, "_blank", "noopener,noreferrer");
  } else if (navigate) {
    navigate(target);
  } else {
    window.location.assign(url.href);
  }
}

/** The kind a requirement is rendered as. Absent on proposals predating the
 *  field, which the card has always treated as an integration. */
function requirementKind(req: ConnectionRequirement): ConnectionRequirementKind {
  return req.kind ?? "integration";
}

/**
 * The requirement that must be satisfied before `req` can be, while it is still
 * unsatisfied — so the row can withhold a connect that could only be refused.
 *
 * Undefined when nothing blocks it: no prerequisite, one already connected, or
 * one naming a requirement this proposal does not carry (there is nothing to
 * wait for, and guessing would strand the row).
 */
function blockingPrerequisite(
  req: ConnectionRequirement,
  all: readonly ConnectionRequirement[],
): ConnectionRequirement | undefined {
  const ref = req.prerequisite;
  if (!ref) return undefined;
  const match = all.find(
    (r) => r.provider === ref.provider && requirementKind(r) === ref.kind,
  );
  return match && !match.connected ? match : undefined;
}

/** What to say in place of a connect the user cannot use yet — the step that
 *  comes first, in the same words its own row offers. */
function blockedNote(prerequisite: ConnectionRequirement): string {
  const label = providerLabel(prerequisite.provider);
  return requirementKind(prerequisite) === "github_app"
    ? `Install ${label} App first`
    : `Connect ${label} first`;
}

function RequirementRow({
  req,
  blockedBy,
  navigate,
  onConnect,
  renderProviderIcon,
}: {
  req: ConnectionRequirement;
  /** The unmet requirement this one waits on, when there is one. */
  blockedBy?: ConnectionRequirement;
  navigate?: (path: string) => void;
  onConnect?: (requirement: ConnectionRequirement) => void | Promise<void>;
  renderProviderIcon?: (provider: string) => ReactNode;
}) {
  const [connecting, setConnecting] = useState(false);
  // The connect can outlive the row (the card is resolved/cancelled while the
  // host's connect UI is open), so guard the busy-state reset against a resolve
  // on an unmounted row.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const label = providerLabel(req.provider);
  const isApp = requirementKind(req) === "github_app";
  const kindLabel = isApp ? `${label} App` : label;
  const statusText = req.connected
    ? isApp
      ? "installed"
      : "connected"
    : isApp
      ? "not installed"
      : "not connected";
  // A host handler makes the requirement actionable regardless of connectUrl (it
  // owns the connect experience). Without one, `connectUrl === null` means "no
  // connect target to offer" (e.g. a github_app requirement on a deploy with no
  // app slug) — show the status without a link.
  //
  // A blocked requirement is never actionable, whatever the host wired: the
  // GitHub App install is claimed through the GitHub connection, so offering it
  // first only sends the user to GitHub for a claim the platform then refuses.
  const canConnect =
    !req.connected &&
    !blockedBy &&
    (Boolean(onConnect) || req.connectUrl !== null);
  const target = req.connectUrl ?? "/app/integrations";

  // In-place connect when the host wired a handler; otherwise navigate to the
  // requirement's connect target (the legacy, still-supported path for hosts
  // that route the user to their own integrations surface).
  const handleConnect = () => {
    if (!onConnect) {
      openConnect(target, navigate);
      return;
    }
    setConnecting(true);
    // Call synchronously so a host that must open a popup does so inside the user
    // gesture (popup-blocker safe). Contain BOTH a synchronous throw and an async
    // rejection — this is a public prop — so a misbehaving handler can neither
    // leak an unhandled rejection nor wedge the busy state.
    let pending: void | Promise<void>;
    try {
      pending = onConnect(req);
    } catch {
      if (mountedRef.current) setConnecting(false);
      return;
    }
    void Promise.resolve(pending)
      .catch(() => {})
      .finally(() => {
        if (mountedRef.current) setConnecting(false);
      });
  };

  // Host-supplied brand icon (its integrations catalog knows the real provider
  // marks); fall back to the shared sandbox-ui ProviderIcon (real integration
  // marks — Slack, GitHub, … — with a deterministic monogram behind them) when
  // the host didn't wire one or returns nothing for a provider it doesn't
  // recognize. `renderProviderIcon` is an untrusted host callback run during
  // render, so contain a throw (a host that indexes a catalog without guarding
  // an unknown provider) the same way `onConnect` is contained above — one bad
  // mark must not crash the card.
  let providerIcon: ReactNode;
  try {
    providerIcon = renderProviderIcon?.(req.provider) ?? null;
  } catch {
    providerIcon = null;
  }

  return (
    <li className="flex items-center justify-between gap-2 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        {providerIcon ?? (
          <ProviderIcon
            id={req.provider}
            size={16}
            className="rounded-[4px]"
          />
        )}
        <span className="truncate font-medium text-foreground">{kindLabel}</span>
        <span className="flex shrink-0 items-center gap-1">
          {/* Filled vs outlined dot is a non-color (shape) cue for the
              connected state, so it reads for color-blind users too — the
              status text alone would lean on color. */}
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              req.connected ? "bg-primary" : "border border-muted-foreground"
            }`}
          />
          <span
            className={req.connected ? "text-primary" : "text-muted-foreground"}
          >
            {statusText}
          </span>
        </span>
      </span>
      {blockedBy && !req.connected && (
        // Named rather than silent: a row with no affordance and no reason reads
        // as broken. The step it waits on is the row above (the server lists a
        // prerequisite first), so this points at something already on screen.
        <span className="shrink-0 text-muted-foreground text-xs">
          {blockedNote(blockedBy)}
        </span>
      )}
      {canConnect && (
        <button
          type="button"
          onClick={handleConnect}
          disabled={connecting}
          className="shrink-0 rounded border border-primary px-2 py-0.5 font-medium text-primary text-sm transition-colors hover:bg-primary/10 disabled:opacity-50"
        >
          {connecting
            ? isApp
              ? "Installing…"
              : "Connecting…"
            : isApp
              ? "Install"
              : "Connect"}
        </button>
      )}
    </li>
  );
}
