import { type KeyboardEvent, type PointerEvent, useRef } from "react";

export interface ResizeHandleProps {
  width: number;
  minWidth: number;
  maxWidth: number;
  /** The pane edge the grip sits on: "left" for a right-anchored pane (dragging left widens it), "right" for a left-anchored one. */
  edge?: "left" | "right";
  /** Accessible name, such as "Resize assistant panel". */
  label: string;
  /** Live (non-persisted) width during a drag: the raw pointer-derived width, NOT clamped; the consumer clamps. */
  onPreview: (next: number) => void;
  /** Persist the final width, once on release; skipped when the pointer never moved. */
  onCommit: (next: number) => void;
  /** Keyboard resize delta in px (the consumer clamps and persists). */
  onNudge: (deltaPx: number) => void;
  /** Double-click: return to the default width. */
  onReset?: () => void;
  className?: string;
}

/** Split the first row of a positioned two-row grid. The parent owns its
 * grid-template-rows and keeps the percentage across viewport changes. */
export interface ResizeRowProps {
  percent: number;
  minPercent: number;
  maxPercent: number;
  label: string;
  onResize: (percent: number) => void;
  onReset?: () => void;
  className?: string;
}

/** An ARIA window splitter. Columns use 24 px steps, rows use 5% steps. */
export function ResizeHandle(props: ResizeHandleProps | ResizeRowProps) {
  const rows = "percent" in props;
  const value = rows ? props.percent : props.width;
  const min = rows ? props.minPercent : props.minWidth;
  const max = rows ? props.maxPercent : props.maxWidth;
  const left = !rows && props.edge !== "right";
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const dragRef = useRef<{ id: number; origin: number; scale: number; start: number; last: number } | null>(null);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    const height = rows ? e.currentTarget.parentElement?.clientHeight : 1;
    if (!height) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      id: e.pointerId,
      origin: rows ? e.clientY : e.clientX,
      scale: rows ? 100 / height : left ? -1 : 1,
      start: value,
      last: value,
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    const raw = drag.start + ((rows ? e.clientY : e.clientX) - drag.origin) * drag.scale;
    const next = rows ? clamp(raw) : raw;
    if (Math.abs(next - drag.last) < 1) return;
    drag.last = next;
    if (rows) props.onResize(next);
    else props.onPreview(next);
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!rows && drag.last !== drag.start) props.onCommit(drag.last);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (rows) {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      props.onResize(clamp(value + (e.key === "ArrowUp" ? -5 : 5)));
    } else {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      props.onNudge((e.key === "ArrowRight" ? 24 : -24) * (left ? -1 : 1));
    }
  };

  const position = rows
    ? "inset-x-0 bottom-0 h-5 translate-y-1/2 cursor-ns-resize [grid-area:1/1/2/2]"
    : `inset-y-0 w-2 cursor-ew-resize ${left ? "left-0 -translate-x-1/2" : "right-0 translate-x-1/2"}`;

  return (
    // biome-ignore lint/a11y/useSemanticElements: an ARIA window splitter has no native HTML equivalent.
    <div
      role="separator"
      aria-orientation={rows ? "horizontal" : "vertical"}
      aria-label={props.label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={rows ? value + "%" : undefined}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={props.onReset}
      className={`group absolute z-10 flex touch-none items-center justify-center ${position} ${props.className ?? ""}`}
    >
      <span
        aria-hidden="true"
        className={`rounded-full bg-border transition-colors group-hover:bg-primary group-focus:bg-primary ${rows ? "h-1 w-12" : "h-10 w-1"}`}
      />
    </div>
  );
}
