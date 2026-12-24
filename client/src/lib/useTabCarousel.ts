import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

interface UseTabCarouselOptions<T extends string> {
  tabs: readonly T[];
  activeTab: T;
  onChangeTab: (tab: T) => void;
  disabled?: boolean;
  insideDialog?: boolean;
  outsideWheelScopeRef?: { current: HTMLElement | null };
}

const WHEEL_IDLE_RESET_MS = 140;
const WHEEL_COOLDOWN_MS = 380;
const WHEEL_DELTA_THRESHOLD = 55;

function hasOverflowingHorizontalScrollAncestor(
  target: EventTarget | null,
  stopAt: HTMLElement | null
): boolean {
  if (!(target instanceof Element)) return false;
  let el: HTMLElement | null = target instanceof HTMLElement ? target : target.parentElement;
  while (el && el !== stopAt && el !== document.body) {
    const style = window.getComputedStyle(el);
    if (
      (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      el.scrollWidth > el.clientWidth + 2
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Mirrors CalendarView's native scroll-snap + mouse click-and-drag carousel
 * for top-level app tabs while deferring to .calendar-snap-scroller and modals.
 */
export function useTabCarousel<T extends string>({
  tabs,
  activeTab,
  onChangeTab,
  disabled = false,
  insideDialog = false,
  outsideWheelScopeRef,
}: UseTabCarouselOptions<T>) {
  const activeIndex = Math.max(0, tabs.indexOf(activeTab));
  const [previewIndex, setPreviewIndex] = useState(activeIndex);
  const [isDragging, setIsDragging] = useState(false);
  const [slideDirection, setSlideDirection] = useState<'next' | 'prev' | null>(null);

  const [carouselEl, setCarouselEl] = useState<HTMLDivElement | null>(null);
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const attachCarouselRef = useCallback((node: HTMLDivElement | null) => {
    carouselRef.current = node;
    setCarouselEl(node);
  }, []);
  const isCommittingRef = useRef(false);
  const isSyncingRef = useRef(false);
  const targetPanelRef = useRef(activeIndex);
  const lastStepAtRef = useRef(0);
  const scrollFallbackTimerRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const prevCommittedIndexRef = useRef(activeIndex);

  const mouseDragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startScrollLeft: number;
    moved: boolean;
    startTime: number;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startScrollLeft: 0,
    moved: false,
    startTime: 0,
  });

  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const insideDialogRef = useRef(insideDialog);
  insideDialogRef.current = insideDialog;

  const outsideWheelScopeRefRef = useRef(outsideWheelScopeRef);
  outsideWheelScopeRefRef.current = outsideWheelScopeRef;

  const onChangeTabRef = useRef(onChangeTab);
  onChangeTabRef.current = onChangeTab;

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const syncCarouselToIndex = useCallback((idx: number) => {
    const el = carouselRef.current;
    if (!el) return;
    const w = el.clientWidth;
    if (w <= 0) return;
    const targetLeft = idx * w;
    if (Math.abs(el.scrollLeft - targetLeft) < 0.5) return;
    isSyncingRef.current = true;
    el.style.scrollSnapType = 'none';
    el.scrollLeft = targetLeft;
    void el.offsetWidth;
    el.style.scrollSnapType = 'x mandatory';
    window.requestAnimationFrame(() => {
      isSyncingRef.current = false;
    });
  }, []);

  useLayoutEffect(() => {
    if (!carouselEl) return;
    const prevIdx = prevCommittedIndexRef.current;
    prevCommittedIndexRef.current = activeIndex;
    syncCarouselToIndex(activeIndex);
    setPreviewIndex(activeIndex);
    isCommittingRef.current = false;
    targetPanelRef.current = activeIndex;
    if (!insideDialogRef.current && prevIdx !== activeIndex && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [carouselEl, activeIndex, syncCarouselToIndex]);

  useEffect(() => {
    if (!carouselEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!mouseDragRef.current.active) {
        syncCarouselToIndex(activeIndexRef.current);
      }
    });
    observer.observe(carouselEl);
    return () => observer.disconnect();
  }, [carouselEl, syncCarouselToIndex]);

  const navigateToTab = useCallback(
    (nextTab: T) => {
      const nextIdx = tabs.indexOf(nextTab);
      if (nextIdx < 0) return;
      if (nextIdx === activeIndex) {
        const el = carouselRef.current;
        const w = el?.clientWidth ?? 0;
        if (el && w > 0) {
          targetPanelRef.current = nextIdx;
          el.scrollTo({ left: nextIdx * w, behavior: 'smooth' });
        }
        setPreviewIndex(nextIdx);
        return;
      }

      const el = carouselRef.current;
      const w = el?.clientWidth ?? 0;
      const delta = nextIdx - activeIndex;
      if (Math.abs(delta) <= 1 && el && w > 0) {
        targetPanelRef.current = nextIdx;
        lastStepAtRef.current = performance.now();
        setSlideDirection(null);
        el.scrollTo({ left: nextIdx * w, behavior: 'smooth' });
        return;
      }

      setPreviewIndex(nextIdx);
      setSlideDirection(delta > 0 ? 'next' : 'prev');
      onChangeTab(nextTab);
    },
    [tabs, activeIndex, onChangeTab]
  );

  // Commit adjacent tab when native scroll-snap settles
  useEffect(() => {
    const el = carouselEl;
    if (!el) return;

    const commitIfSettled = () => {
      if (isCommittingRef.current || mouseDragRef.current.active) return;
      const w = el.clientWidth;
      if (w <= 0) return;
      const rawIdx = el.scrollLeft / w;
      const maxIdx = tabsRef.current.length - 1;
      const nearestIdx = Math.max(0, Math.min(maxIdx, Math.round(rawIdx)));
      if (Math.abs(rawIdx - nearestIdx) <= 0.15 && nearestIdx !== activeIndexRef.current) {
        isCommittingRef.current = true;
        setSlideDirection(null);
        onChangeTabRef.current(tabsRef.current[nearestIdx]);
      }
    };

    const handleScroll = () => {
      const w = el.clientWidth;
      const targetLeft = activeIndexRef.current * w;
      if (isSyncingRef.current && w > 0 && Math.abs(el.scrollLeft - targetLeft) < 2) {
        isSyncingRef.current = false;
        return;
      }
      if (w > 0) {
        const ratio = el.scrollLeft / w;
        const maxIdx = tabsRef.current.length - 1;
        const nextPreview = Math.max(0, Math.min(maxIdx, Math.round(ratio)));
        setPreviewIndex((prev) => (prev === nextPreview ? prev : nextPreview));

        const delayMs = ratio <= 0.05 || ratio >= maxIdx - 0.05 ? 45 : 65;
        if (scrollFallbackTimerRef.current !== null) {
          window.clearTimeout(scrollFallbackTimerRef.current);
        }
        scrollFallbackTimerRef.current = window.setTimeout(() => {
          scrollFallbackTimerRef.current = null;
          commitIfSettled();
        }, delayMs);
      }
    };

    const handleScrollEnd = () => {
      if (scrollFallbackTimerRef.current !== null) {
        window.clearTimeout(scrollFallbackTimerRef.current);
        scrollFallbackTimerRef.current = null;
      }
      commitIfSettled();
    };

    el.addEventListener('scroll', handleScroll, { passive: true });
    el.addEventListener('scrollend', handleScrollEnd);
    return () => {
      el.removeEventListener('scroll', handleScroll);
      el.removeEventListener('scrollend', handleScrollEnd);
      if (scrollFallbackTimerRef.current !== null) {
        window.clearTimeout(scrollFallbackTimerRef.current);
      }
    };
  }, [carouselEl]);

  // Forward horizontal trackpad wheel swipes above the carousel (header / portfolio strip)
  useEffect(() => {
    const wheelState = {
      accumX: 0,
      accumY: 0,
      lastEventAt: 0,
      lastTriggerAt: 0,
      locked: false,
      lastDir: 0 as -1 | 0 | 1,
    };

    const handleOutsideWheel = (e: WheelEvent) => {
      if (disabledRef.current || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      const el = carouselRef.current;
      if (!el || !target) return;
      if (el.contains(target)) return;
      if (target.closest('[data-no-tab-swipe="true"]')) return;
      if (insideDialogRef.current) {
        const scope = outsideWheelScopeRefRef.current?.current;
        if (!scope || !scope.contains(target)) return;
      } else if (
        target.closest('.calendar-snap-scroller, [role="dialog"]') ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }

      const scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? window.innerWidth : 1;
      const dx = e.deltaX * scale;
      const dy = e.deltaY * scale;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);
      if (absDx < 1 && absDy < 1) return;

      const now = performance.now();
      if (now - wheelState.lastEventAt > WHEEL_IDLE_RESET_MS) {
        wheelState.accumX = 0;
        wheelState.accumY = 0;
        wheelState.locked = false;
        wheelState.lastDir = 0;
      }
      wheelState.lastEventAt = now;

      if (wheelState.locked) return;
      if (absDy >= absDx || absDx <= 1) {
        wheelState.accumX = 0;
        wheelState.accumY = 0;
        return;
      }

      const dir: -1 | 1 = dx > 0 ? 1 : -1;
      if (wheelState.lastDir !== 0 && wheelState.lastDir !== dir) {
        wheelState.accumX = 0;
        wheelState.accumY = 0;
      }
      wheelState.lastDir = dir;
      wheelState.accumX += dx;
      wheelState.accumY += dy;

      if (
        Math.abs(wheelState.accumX) >= WHEEL_DELTA_THRESHOLD &&
        Math.abs(wheelState.accumX) > Math.abs(wheelState.accumY) * 1.35 &&
        now - wheelState.lastTriggerAt >= WHEEL_COOLDOWN_MS
      ) {
        wheelState.locked = true;
        wheelState.lastTriggerAt = now;
        wheelState.accumX = 0;
        wheelState.accumY = 0;

        const w = el.clientWidth;
        const maxIdx = tabsRef.current.length - 1;
        const nextIdx = Math.max(0, Math.min(maxIdx, activeIndexRef.current + dir));
        if (nextIdx !== activeIndexRef.current && w > 0) {
          targetPanelRef.current = nextIdx;
          el.scrollTo({ left: nextIdx * w, behavior: 'smooth' });
        }
      }
    };

    window.addEventListener('wheel', handleOutsideWheel, { passive: true });
    return () => window.removeEventListener('wheel', handleOutsideWheel);
  }, []);

  const handleMouseDragDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabledRef.current || e.pointerType !== 'mouse' || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    const blockSelector = insideDialogRef.current
      ? '[data-no-tab-swipe="true"], button, a, input, select, textarea, [contenteditable="true"], [role="slider"], .recharts-wrapper'
      : '.calendar-snap-scroller, [role="dialog"], [data-no-tab-swipe="true"], button, a, input, select, textarea, [contenteditable="true"], [role="slider"], .recharts-wrapper';
    if (target?.closest(blockSelector)) {
      return;
    }
    const el = carouselRef.current;
    if (!el) return;
    if (!insideDialogRef.current && document.querySelector('[role="dialog"]')) return;
    if (hasOverflowingHorizontalScrollAncestor(target, el)) return;

    mouseDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      moved: false,
      startTime: performance.now(),
    };
  };

  const handleMouseDragMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = mouseDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    const el = carouselRef.current;
    if (!el) return;

    const dx = e.clientX - st.startX;
    if (!st.moved) {
      if (Math.abs(dx) <= 8) return;
      st.moved = true;
      el.style.scrollSnapType = 'none';
      setIsDragging(true);
      suppressClickRef.current = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if element cannot capture pointer
      }
    }

    el.scrollLeft = st.startScrollLeft - dx;
  };

  const handleMouseDragEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = mouseDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    const el = carouselRef.current;

    const dx = e.clientX - st.startX;
    const elapsedMs = performance.now() - st.startTime;
    const moved = st.moved;

    st.active = false;
    st.pointerId = null;
    st.moved = false;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }

    if (moved && el) {
      el.style.scrollSnapType = 'x mandatory';
      const w = el.clientWidth;
      const maxIdx = tabsRef.current.length - 1;
      const basePanel =
        w > 0 ? Math.max(0, Math.min(maxIdx, Math.round(st.startScrollLeft / w))) : activeIndexRef.current;
      const velocity = Math.abs(dx) / Math.max(1, elapsedMs);
      let targetPanel = basePanel;
      if (e.type === 'pointerup') {
        if (dx >= 60 || (dx >= 28 && velocity >= 0.45)) {
          targetPanel = Math.max(0, basePanel - 1);
        } else if (dx <= -60 || (dx <= -28 && velocity >= 0.45)) {
          targetPanel = Math.min(maxIdx, basePanel + 1);
        }
      }
      targetPanelRef.current = targetPanel;
      setIsDragging(false);
      if (w > 0) {
        const targetLeft = targetPanel * w;
        if (Math.abs(el.scrollLeft - targetLeft) < 2) {
          if (targetPanel !== activeIndexRef.current) {
            isCommittingRef.current = true;
            setSlideDirection(null);
            onChangeTabRef.current(tabsRef.current[targetPanel]);
          }
        } else {
          el.scrollTo({ left: targetLeft, behavior: 'smooth' });
        }
      }
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  };

  const handleClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickRef.current = false;
    }
  };

  return {
    carouselRef: attachCarouselRef,
    activeIndex,
    previewIndex,
    displayedTab: tabs[previewIndex] ?? activeTab,
    isDragging,
    slideDirection,
    clearSlideDirection: useCallback(() => setSlideDirection(null), []),
    navigateToTab,
    carouselHandlers: {
      onPointerDown: handleMouseDragDown,
      onPointerMove: handleMouseDragMove,
      onPointerUp: handleMouseDragEnd,
      onPointerCancel: handleMouseDragEnd,
      onClickCapture: handleClickCapture,
    },
  };
}
