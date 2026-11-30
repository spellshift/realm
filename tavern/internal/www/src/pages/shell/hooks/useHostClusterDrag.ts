import { RefObject, useCallback, useEffect, useRef, useState } from "react";

interface ActiveHostDragState {
  hostId: string;
  el: HTMLElement;
  stripEl: HTMLDivElement;
  startX: number;
  lastX: number;
  grabOffset: number;
  width: number;
  dragging: boolean;
}

export function useHostClusterDrag(
  stripRef: RefObject<HTMLDivElement>,
  onDragStartCloseMenus: () => void,
  onReorderHosts: (orderedHostIds: string[]) => void
) {
  const activeDragRef = useRef<ActiveHostDragState | null>(null);
  const isDraggingRef = useRef<boolean>(false);
  const [draggingHostId, setDraggingHostId] = useState<string | null>(null);
  const suppressNextClickUntilRef = useRef<number>(0);
  const snapCleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onDragStartCloseMenusRef = useRef(onDragStartCloseMenus);
  const onReorderHostsRef = useRef(onReorderHosts);
  onDragStartCloseMenusRef.current = onDragStartCloseMenus;
  onReorderHostsRef.current = onReorderHosts;

  const beginHostClusterDrag = useCallback(
    (e: React.MouseEvent<HTMLElement>, clusterEl: HTMLElement, hostId: string) => {
      if (e.button !== 0) return;
      const stripEl = stripRef.current;
      if (!stripEl) return;

      e.preventDefault();

      if (snapCleanupTimerRef.current !== null) {
        clearTimeout(snapCleanupTimerRef.current);
        snapCleanupTimerRef.current = null;
      }

      stripEl.querySelectorAll<HTMLElement>("[data-host-group]").forEach((el) => {
        el.style.transition = "";
        el.style.width = "";
        el.style.overflow = "";
        el.style.transform = "";
      });

      const rect = clusterEl.getBoundingClientRect();
      activeDragRef.current = {
        hostId,
        el: clusterEl,
        stripEl,
        startX: e.clientX,
        lastX: e.clientX,
        grabOffset: e.clientX - rect.left,
        width: rect.width,
        dragging: false,
      };
    },
    [stripRef]
  );

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const d = activeDragRef.current;
      if (!d) return;

      const totalDx = e.clientX - d.startX;
      const stepDx = e.clientX - d.lastX;

      if (!d.dragging) {
        if (Math.abs(totalDx) < 5) return;
        d.dragging = true;
        isDraggingRef.current = true;
        setDraggingHostId(d.hostId);
        onDragStartCloseMenusRef.current();
        d.el.style.zIndex = "35";
      }

      e.preventDefault();
      const targetLeft = e.clientX - d.grabOffset;
      const dir = stepDx !== 0 ? Math.sign(stepDx) : Math.sign(totalDx);

      if (dir !== 0) {
        let safety = 0;
        while (safety++ < 12) {
          const items = Array.from(d.stripEl.querySelectorAll<HTMLElement>("[data-host-group]"));
          const idx = items.indexOf(d.el);
          if (idx === -1) break;

          d.el.style.transform = "";
          const curRect = d.el.getBoundingClientRect();
          const dragWidth = curRect.width || d.width;
          const visualLeft = targetLeft;
          const visualRight = targetLeft + dragWidth;
          const visualCenter = targetLeft + dragWidth * 0.5;

          let swapTarget: HTMLElement | null = null;
          let insertBeforeNode: Node | null = null;

          if (dir < 0 && idx > 0) {
            const prevEl = items[idx - 1];
            const prevRect = prevEl.getBoundingClientRect();
            const prevMid = prevRect.left + prevRect.width * 0.5;
            const crossLeft =
              dragWidth <= prevRect.width ? visualCenter < prevMid : visualLeft < prevMid;
            if (crossLeft && prevRect.width > 0) {
              swapTarget = prevEl;
              insertBeforeNode = prevEl;
            }
          } else if (dir > 0 && idx < items.length - 1) {
            const nextEl = items[idx + 1];
            const nextRect = nextEl.getBoundingClientRect();
            const nextMid = nextRect.left + nextRect.width * 0.5;
            const crossRight =
              dragWidth <= nextRect.width ? visualCenter > nextMid : visualRight > nextMid;
            if (crossRight && nextRect.width > 0) {
              swapTarget = nextEl;
              insertBeforeNode = nextEl.nextSibling;
            }
          }

          if (!swapTarget) break;

          const oldLefts = new Map<HTMLElement, number>();
          items.forEach((item) => {
            if (item !== d.el) {
              oldLefts.set(item, item.getBoundingClientRect().left);
            }
          });
          items.forEach((item) => {
            if (item !== d.el) {
              item.style.transition = "none";
              item.style.transform = "";
            }
          });

          d.stripEl.insertBefore(d.el, insertBeforeNode);

          items.forEach((item) => {
            if (item === d.el) return;
            const oldLeft = oldLefts.get(item) ?? 0;
            const newLeft = item.getBoundingClientRect().left;
            const delta = oldLeft - newLeft;
            if (Math.abs(delta) > 0.5) {
              item.style.transition = "none";
              item.style.transform = `translateX(${delta}px)`;
              void item.offsetWidth;
              item.style.transition = "transform 180ms cubic-bezier(0.2, 0.9, 0.2, 1)";
              item.style.transform = "translateX(0px)";
            }
          });
        }
      }

      d.el.style.transform = "";
      const postRect = d.el.getBoundingClientRect();
      const visualDelta = postRect.width > 0 ? targetLeft - postRect.left : totalDx;
      d.el.style.transform = `translateX(${visualDelta}px) scale(1.02)`;
      d.lastX = e.clientX;
    };

    const endDrag = () => {
      const d = activeDragRef.current;
      if (!d) return;
      activeDragRef.current = null;
      if (!d.dragging) {
        isDraggingRef.current = false;
        return;
      }

      suppressNextClickUntilRef.current = Date.now() + 60;
      const newOrder = Array.from(d.stripEl.querySelectorAll<HTMLElement>("[data-host-group]"))
        .map((el) => el.dataset.hostGroup)
        .filter((id): id is string => Boolean(id));

      d.el.style.transition = "transform 180ms cubic-bezier(0.2, 0.9, 0.2, 1)";
      d.el.style.transform = "translateX(0px) scale(1)";

      snapCleanupTimerRef.current = setTimeout(() => {
        snapCleanupTimerRef.current = null;
        isDraggingRef.current = false;
        setDraggingHostId(null);
        if (d.el.isConnected) {
          d.el.style.transition = "";
          d.el.style.transform = "";
          d.el.style.zIndex = "";
        }
        onReorderHostsRef.current(newOrder);
      }, 200);
    };

    const handleCaptureClick = (e: MouseEvent) => {
      if (Date.now() < suppressNextClickUntilRef.current) {
        const target = e.target as HTMLElement | null;
        if (target && stripRef.current?.contains(target)) {
          suppressNextClickUntilRef.current = 0;
          e.preventDefault();
          e.stopPropagation();
        }
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", endDrag);
    window.addEventListener("blur", endDrag);
    document.addEventListener("click", handleCaptureClick, true);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", endDrag);
      window.removeEventListener("blur", endDrag);
      document.removeEventListener("click", handleCaptureClick, true);
      if (snapCleanupTimerRef.current !== null) {
        clearTimeout(snapCleanupTimerRef.current);
      }
    };
  }, [stripRef]);

  return {
    beginHostClusterDrag,
    draggingHostId,
    isDraggingRef,
  };
}
