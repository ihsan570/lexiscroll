import { useEffect, useRef, type TouchEvent } from "react";

export type HorizontalSwipeDirection = "left" | "right";

interface HorizontalSwipeOptions {
  onSwipe: (direction: HorizontalSwipeDirection) => void;
  threshold?: number;
}

export function useHorizontalSwipe({
  onSwipe,
  threshold = 60,
}: HorizontalSwipeOptions) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const suppressClickCleanup = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      suppressClickCleanup.current?.();
    },
    [],
  );

  const onTouchStart = (event: TouchEvent) => {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('input, textarea, select, [data-no-swipe]')
    ) {
      start.current = null;
      return;
    }

    const touch = event.touches[0];
    start.current = touch
      ? { x: touch.clientX, y: touch.clientY }
      : null;
  };

  const onTouchEnd = (event: TouchEvent) => {
    if (!start.current) {
      return;
    }

    const touch = event.changedTouches[0];
    if (!touch) {
      start.current = null;
      return;
    }

    const deltaX = touch.clientX - start.current.x;
    const deltaY = touch.clientY - start.current.y;
    start.current = null;

    if (
      Math.abs(deltaX) > threshold &&
      Math.abs(deltaX) > Math.abs(deltaY) * 1.5
    ) {
      suppressClickCleanup.current?.();
      const onClick = (clickEvent: MouseEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        clickEvent.stopImmediatePropagation();
        suppressClickCleanup.current?.();
      };
      document.addEventListener("click", onClick, true);
      const timeoutId = window.setTimeout(() => {
        document.removeEventListener("click", onClick, true);
        suppressClickCleanup.current = null;
      }, 500);
      suppressClickCleanup.current = () => {
        window.clearTimeout(timeoutId);
        document.removeEventListener("click", onClick, true);
        suppressClickCleanup.current = null;
      };
      onSwipe(deltaX < 0 ? "left" : "right");
    }
  };

  return { onTouchStart, onTouchEnd };
}
