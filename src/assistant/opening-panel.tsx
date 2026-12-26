/**
 * What the assistant shows from the moment it opens until its panel's code has
 * arrived: the header, and a message box that can be typed in at once. The box
 * writes to the conversation's own draft and sends with it, so nothing typed in
 * that moment is lost, and the panel's composer continues with the same words,
 * focus and caret.
 */

import { focusRing } from "@tangle-network/ui/utils";
import { ArrowUp } from "lucide-react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { AssistantPanelToggle } from "./panel-toggle";
import type { AssistantChat } from "./useAssistantChat";

export interface Caret {
  start: number;
  end: number;
}

export function OpeningPanel({
  chat,
  failed,
  onRetry,
  onClose,
  onSend,
  caretRef,
}: {
  chat: AssistantChat;
  /** The panel's code did not arrive. */
  failed: boolean;
  onRetry: () => void;
  onClose: () => void;
  onSend: (message: string) => void;
  /** Receives the caret as the box leaves, when the person was typing in it. */
  caretRef: RefObject<Caret | null>;
}) {
  const [text, setText] = useState(chat.draftRef.current);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const write = (next: string) => {
    chat.draftRef.current = next;
    setText(next);
  };
  // Until the conversation can take it, the message waits in the box.
  const canSend =
    Boolean(text.trim()) && !chat.restoring && chat.state.status === "idle";
  const send = () => {
    if (!canSend) return;
    write("");
    onSend(text.trim());
  };
  // Runs while the box is still in the document.
  useLayoutEffect(() => {
    const box = boxRef.current;
    return () => {
      caretRef.current =
        box && document.activeElement === box
          ? { start: box.selectionStart, end: box.selectionEnd }
          : null;
    };
  }, [caretRef]);
  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex h-[var(--shell-header-height,3.5rem)] shrink-0 items-center gap-2 border-border border-b px-3">
        <AssistantPanelToggle open onToggle={onClose} />
        <h2 className="font-semibold text-[length:var(--font-size-sm)] text-foreground">
          Assistant
        </h2>
      </div>
      <div className="mx-auto mt-auto flex w-full max-w-3xl flex-col gap-2 p-3">
        {failed && (
          <p role="alert" className="text-foreground text-sm">
            The assistant didn't load.{" "}
            <button
              type="button"
              onClick={onRetry}
              className={`font-medium underline ${focusRing}`}
            >
              Try again
            </button>
          </p>
        )}
        {/* The composer's own frame, by its stylesheet: its code is what is on
            the way. */}
        <div className="tc-composer" data-expanded="true">
          <textarea
            ref={boxRef}
            aria-label="Message input"
            placeholder="Message the assistant…"
            rows={1}
            value={text}
            onChange={(event) => write(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey) return;
              // Enter commits the candidate while one is composed.
              if (event.nativeEvent.isComposing) return;
              event.preventDefault();
              send();
            }}
            className="w-full resize-none bg-transparent px-1.5 py-1 text-[length:var(--type-composer,20px)] text-foreground leading-7 placeholder:text-muted-foreground"
          />
          <div className="tc-toolbar">
            <button
              type="button"
              className="tc-send"
              aria-label="Send"
              title="Send"
              disabled={!canSend}
              onClick={send}
            >
              <ArrowUp size={20} strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
