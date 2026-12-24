/**
 * The one-time reveal of an API key the assistant made. The server returns the
 * secret once, in the approval's result, and the API keys page never shows it
 * again, so a host without this card would hand its user a key they cannot
 * copy. The panel renders it unless the host passes its own
 * `renderConfirmedResult`; a host that adds cards of its own calls this for the
 * rest.
 */

import { CopyButton } from "@tangle-network/ui/primitives";
import { type ReactNode, useState } from "react";
import type { ConfirmedResult } from "./types";

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The key card for a `create_api_key` result that carries a secret; null for
 *  every other result. */
export function confirmedKeyCard(result: ConfirmedResult): ReactNode {
  if (result.name !== "create_api_key") return null;
  const output =
    result.output && typeof result.output === "object"
      ? (result.output as Record<string, unknown>)
      : {};
  const secret = text(output.key);
  return secret ? <KeyCard secret={secret} name={text(output.name)} /> : null;
}

function KeyCard({ secret, name }: { secret: string; name: string | null }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="rounded-lg border border-border bg-card p-3 text-sm">
      <p className="font-semibold text-foreground">{name ?? "Your new key"}</p>
      <p className="mt-1 text-muted-foreground">
        Copy it now. You can only see it once.
      </p>
      <input
        // A field, so a key that could not be copied can be selected by hand.
        type={shown ? "text" : "password"}
        value={secret}
        readOnly
        autoComplete="off"
        aria-label="New API key"
        onFocus={(e) => e.currentTarget.select()}
        className="mt-2 w-full min-w-0 rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-foreground"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <CopyButton
          text={secret}
          label="Copy key"
          copiedLabel="Key copied"
          failedLabel="Copy failed. Select the key and copy it."
        />
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground"
        >
          {shown ? "Hide" : "Show"}
        </button>
      </div>
    </div>
  );
}
