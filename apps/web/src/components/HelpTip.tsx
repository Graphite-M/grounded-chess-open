import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

/** Gap between the term and its tip, and the page margin the tip keeps. */
const GAP_PX = 6;
const GUTTER_PX = 16;

interface TipPosition {
  top: number;
  left: number;
}

/**
 * On-demand help for a term an amateur may not know: one plain sentence that
 * appears on hover (desktop), on tap (touch) and on keyboard focus, and that
 * screen readers read as the term's description (aria-describedby). The
 * description stays in the page while hidden, so assistive technology always
 * has it; the visible bubble is drawn in a portal so no card clips it.
 * Escape, a tap elsewhere, scrolling or resizing closes it.
 */
export function HelpTip({
  tip,
  children,
  className = "",
  style,
}: {
  tip: string;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  const descriptionId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const pointerTypeRef = useRef("");
  const focusOpenedRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<TipPosition | null>(null);

  const close = useCallback(() => {
    focusOpenedRef.current = false;
    setOpen(false);
    setPosition(null);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const bubble = bubbleRef.current;
    if (!trigger || !bubble) return;
    const anchor = trigger.getBoundingClientRect();
    const size = bubble.getBoundingClientRect();
    const below = anchor.bottom + GAP_PX;
    const fitsBelow = below + size.height <= window.innerHeight - GUTTER_PX;
    const top = fitsBelow ? below : Math.max(GUTTER_PX, anchor.top - GAP_PX - size.height);
    const centered = anchor.left + anchor.width / 2 - size.width / 2;
    const left = Math.min(
      Math.max(GUTTER_PX, centered),
      Math.max(GUTTER_PX, window.innerWidth - GUTTER_PX - size.width),
    );
    setPosition({ top, left });
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && triggerRef.current?.contains(target)) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open, close]);

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        aria-describedby={descriptionId}
        className={`help-term ${className}`.trim()}
        style={style}
        onPointerDown={(event: ReactPointerEvent) => {
          pointerTypeRef.current = event.pointerType;
        }}
        onPointerEnter={(event: ReactPointerEvent) => {
          if (event.pointerType === "mouse") setOpen(true);
        }}
        onPointerLeave={(event: ReactPointerEvent) => {
          if (event.pointerType === "mouse") close();
        }}
        onFocus={() => {
          if (!open) focusOpenedRef.current = true;
          setOpen(true);
        }}
        onBlur={close}
        onClick={() => {
          const pointerType = pointerTypeRef.current;
          pointerTypeRef.current = "";
          // Hover already shows the tip for a mouse; a tap that just focused
          // the term keeps it open; a second tap or Enter toggles it.
          if (pointerType === "mouse") return;
          if (focusOpenedRef.current) {
            focusOpenedRef.current = false;
            return;
          }
          setOpen((wasOpen) => !wasOpen);
        }}
      >
        {children}
      </button>
      <span id={descriptionId} className="sr-only">
        {tip}
      </span>
      {open &&
        createPortal(
          <div
            ref={bubbleRef}
            role="tooltip"
            aria-hidden="true"
            className="help-tip"
            style={{
              top: position?.top ?? 0,
              left: position?.left ?? 0,
              visibility: position ? "visible" : "hidden",
            }}
          >
            {tip}
          </div>,
          document.body,
        )}
    </>
  );
}
