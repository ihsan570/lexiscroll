import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { X } from "lucide-react";
import YouGlishWidget from "./YouGlishWidget";

interface YouGlishSheetProps {
  term: string;
  onClose: () => void;
}

interface SheetDrag {
  pointerId: number;
  startY: number;
  startHeightVh: number;
  maxDownward: number;
  moved: boolean;
}

export default function YouGlishSheet({
  term,
  onClose,
}: YouGlishSheetProps) {
  const [heightVh, setHeightVh] = useState(70);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<SheetDrag | null>(null);
  const suppressClickRef = useRef(false);
  const pointerListenersRef = useRef<{
    move: (event: PointerEvent) => void;
    up: (event: PointerEvent) => void;
    cancel: (event: PointerEvent) => void;
  } | null>(null);

  const removePointerListeners = () => {
    const listeners = pointerListenersRef.current;
    if (!listeners) {
      return;
    }
    window.removeEventListener("pointermove", listeners.move);
    window.removeEventListener("pointerup", listeners.up);
    window.removeEventListener("pointercancel", listeners.cancel);
    pointerListenersRef.current = null;
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      removePointerListeners();
    };
  }, [onClose]);

  const toggleHeight = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setHeightVh((current) => (current < 81 ? 92 : 70));
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeightVh: heightVh,
      maxDownward: 0,
      moved: false,
    };
    removePointerListeners();
    const listeners = {
      move: (pointerEvent: PointerEvent) => handlePointerMove(pointerEvent),
      up: (pointerEvent: PointerEvent) =>
        finishPointerDrag(pointerEvent, true),
      cancel: (pointerEvent: PointerEvent) =>
        finishPointerDrag(pointerEvent, false),
    };
    pointerListenersRef.current = listeners;
    window.addEventListener("pointermove", listeners.move);
    window.addEventListener("pointerup", listeners.up);
    window.addEventListener("pointercancel", listeners.cancel);
    setDragging(true);
  };

  const handlePointerMove = (event: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    const deltaY = event.clientY - drag.startY;
    if (Math.abs(deltaY) > 6) {
      drag.moved = true;
    }
    drag.maxDownward = Math.max(drag.maxDownward, deltaY);
    const deltaVh = (-deltaY / Math.max(window.innerHeight, 1)) * 100;
    setHeightVh(
      Math.min(92, Math.max(70, drag.startHeightVh + deltaVh)),
    );
  };

  const finishPointerDrag = (
    event: PointerEvent,
    allowDismiss: boolean,
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    removePointerListeners();
    dragRef.current = null;
    setDragging(false);
    setHeightVh((current) => (current >= 81 ? 92 : 70));
    if (drag.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 350);
    }

    drag.maxDownward = Math.max(
      drag.maxDownward,
      event.clientY - drag.startY,
    );
    const collapseDistance =
      (Math.max(0, drag.startHeightVh - 70) / 100) *
      Math.max(window.innerHeight, 1);
    if (allowDismiss && drag.maxDownward > collapseDistance + 96) {
      onClose();
    }
  };

  return (
    <div
      className="youglish-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={`Real video examples for ${term}`}
        onClick={(event) => event.stopPropagation()}
        className={`youglish-sheet${dragging ? " youglish-sheet--dragging" : ""}`}
        style={{ height: `${heightVh}vh` }}
      >
        <button
          type="button"
          className="youglish-sheet__grabber-area touch-none"
          aria-label="Drag to resize video examples, or tap to toggle height"
          aria-expanded={heightVh > 70}
          onClick={toggleHeight}
          onPointerDown={handlePointerDown}
        >
          <span className="youglish-sheet__grabber" aria-hidden="true" />
        </button>
        <header className="youglish-sheet__header">
          <div>
            <span className="eyebrow">REAL CLIPS</span>
            <h2>{term}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Close video examples"
          >
            <X size={20} />
          </button>
        </header>
        <div className="youglish-sheet__content">
          <YouGlishWidget term={term} />
        </div>
      </section>
    </div>
  );
}
