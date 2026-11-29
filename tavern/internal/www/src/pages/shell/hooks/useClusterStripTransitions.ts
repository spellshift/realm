import { RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

interface PendingSnapshot {
  rects: Map<string, DOMRect>;
  plusLeft: number | null;
}

export function useClusterStripTransitions(
  stripRef: RefObject<HTMLDivElement>,
  revealTabIdRef: RefObject<string | null>,
  isDraggingRef: RefObject<boolean>,
  dependencySignature: string
) {
  const scrollLeftRef = useRef<number>(0);
  const prevSnapshotRef = useRef<PendingSnapshot | null>(null);
  const cleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const captureSnapshotBeforeMutation = useCallback(() => {
    const stripEl = stripRef.current;
    if (!stripEl || isDraggingRef.current) return;

    scrollLeftRef.current = stripEl.scrollLeft;

    const rects = new Map<string, DOMRect>();
    stripEl.querySelectorAll<HTMLElement>("[data-host-group]").forEach((el) => {
      const hostId = el.dataset.hostGroup;
      if (!hostId) return;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        rects.set(hostId, rect);
      }
    });

    const plusBtn = stripEl.parentElement?.querySelector<HTMLElement>(
      "[data-testid='open-launcher-btn']"
    );
    let plusLeft: number | null = null;
    if (plusBtn) {
      const r = plusBtn.getBoundingClientRect();
      if (r.width > 0) plusLeft = r.left;
    }

    if (rects.size > 0 || plusLeft !== null) {
      prevSnapshotRef.current = { rects, plusLeft };
    }
  }, [stripRef, isDraggingRef]);

  useLayoutEffect(() => {
    const stripEl = stripRef.current;
    if (!stripEl) return;

    stripEl.scrollLeft = scrollLeftRef.current;

    const revealId = revealTabIdRef?.current ?? null;
    if (revealId && revealTabIdRef && "current" in revealTabIdRef) {
      (revealTabIdRef as React.MutableRefObject<string | null>).current = null;
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(revealId)
        : revealId.replace(/"/g, '\\"');
      const targetEl = stripEl.querySelector<HTMLElement>(`[data-tab-id="${escaped}"]`);
      if (targetEl && stripEl.clientWidth > 0) {
        const stripRect = stripEl.getBoundingClientRect();
        const tabRect = targetEl.getBoundingClientRect();
        if (tabRect.width > 0) {
          if (tabRect.left < stripRect.left + 8) {
            stripEl.scrollLeft = Math.max(
              0,
              stripEl.scrollLeft - (stripRect.left + 8 - tabRect.left)
            );
          } else if (tabRect.right > stripRect.right - 8) {
            stripEl.scrollLeft += tabRect.right - (stripRect.right - 8);
          }
          scrollLeftRef.current = stripEl.scrollLeft;
        }
      }
    }

    const snap = prevSnapshotRef.current;
    prevSnapshotRef.current = null;
    if (!snap || isDraggingRef.current) {
      return;
    }

    if (cleanupTimerRef.current !== null) {
      clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }

    const animatedNodes: Array<{ el: HTMLElement; targetWidth: number | null }> = [];
    const newItems = Array.from(stripEl.querySelectorAll<HTMLElement>("[data-host-group]"));
    const newRects = new Map<string, DOMRect>();
    newItems.forEach((el) => {
      const hostId = el.dataset.hostGroup;
      if (hostId) {
        newRects.set(hostId, el.getBoundingClientRect());
      }
    });

    newItems.forEach((el) => {
      const hostId = el.dataset.hostGroup;
      if (!hostId) return;
      const oldRect = snap.rects.get(hostId);
      const newRect = newRects.get(hostId);
      if (!oldRect || !newRect || newRect.width <= 0) return;

      const dx = oldRect.left - newRect.left;
      const dw = Math.abs(oldRect.width - newRect.width);
      if (dw > 2) {
        el.style.transition = "none";
        el.style.width = `${oldRect.width}px`;
        el.style.overflow = "hidden";
        if (Math.abs(dx) > 0.5) {
          el.style.transform = `translateX(${dx}px)`;
        }
        animatedNodes.push({ el, targetWidth: newRect.width });
      } else if (Math.abs(dx) > 0.5) {
        el.style.transition = "none";
        el.style.transform = `translateX(${dx}px)`;
        animatedNodes.push({ el, targetWidth: null });
      }
    });

    const newPlus = stripEl.parentElement?.querySelector<HTMLElement>(
      "[data-testid='open-launcher-btn']"
    );
    let plusDx = 0;
    if (snap.plusLeft !== null && newPlus) {
      const r = newPlus.getBoundingClientRect();
      if (r.width > 0) {
        plusDx = snap.plusLeft - r.left;
        if (Math.abs(plusDx) > 0.5) {
          newPlus.style.transition = "none";
          newPlus.style.transform = `translateX(${plusDx}px)`;
        }
      }
    }

    if (animatedNodes.length === 0 && Math.abs(plusDx) <= 0.5) {
      return;
    }

    void stripEl.offsetWidth;

    animatedNodes.forEach(({ el, targetWidth }) => {
      if (targetWidth !== null) {
        el.style.transition =
          "width 240ms cubic-bezier(0.22, 1, 0.36, 1), transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
        el.style.width = `${targetWidth}px`;
        el.style.transform = "translateX(0px)";
      } else {
        el.style.transition = "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
        el.style.transform = "translateX(0px)";
      }
    });

    if (Math.abs(plusDx) > 0.5 && newPlus) {
      newPlus.style.transition = "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
      newPlus.style.transform = "translateX(0px)";
    }

    cleanupTimerRef.current = setTimeout(() => {
      cleanupTimerRef.current = null;
      animatedNodes.forEach(({ el }) => {
        if (!el.isConnected) return;
        el.style.transition = "";
        el.style.width = "";
        el.style.overflow = "";
        el.style.transform = "";
      });
      if (newPlus && newPlus.isConnected) {
        newPlus.style.transition = "";
        newPlus.style.transform = "";
      }
    }, 260);
  }, [dependencySignature, stripRef, revealTabIdRef, isDraggingRef]);

  useEffect(() => {
    const stripEl = stripRef.current;
    if (!stripEl) return;
    const handleScroll = () => {
      scrollLeftRef.current = stripEl.scrollLeft;
    };
    stripEl.addEventListener("scroll", handleScroll, { passive: true });
    return () => stripEl.removeEventListener("scroll", handleScroll);
  }, [stripRef]);

  useEffect(() => {
    return () => {
      if (cleanupTimerRef.current !== null) {
        clearTimeout(cleanupTimerRef.current);
      }
    };
  }, []);

  return { captureSnapshotBeforeMutation };
}
