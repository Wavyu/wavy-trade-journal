import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Compass,
  Edit3,
  Flame,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  ShieldAlert,
  TrendingUp,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import {
  buildCalendarMonth,
  buildMonthActivityMap,
  buildRecentMonthsPnl,
  buildSectorColorMap,
  getLocalTodayIso,
  getMonthLabel,
  getTradePillTheme,
  parseMonthQuery,
  type CalendarColorMode,
  type CalendarMonthData,
  type ExecutionPin,
  type RecentMonthPnl,
  type WeekBarSegment,
} from '../lib/calendar';
import { calcDaysHeld, calcLiveR, calcUnrealizedPnl, formatDateEu, formatMoney, formatPct, formatPrice, toBaseAmount } from '../lib/strategy';
import { ENTRY_LINE_LABELS, type MonthlyNote, type PortfolioSummary, type Trade } from '../types/trading';

interface CalendarViewProps {
  trades: Trade[];
  portfolio: PortfolioSummary | null;
  monthlyNotes?: MonthlyNote[];
  showExamples?: boolean;
  onSetShowExamples?: (next: boolean) => void;
  showPaperTrades?: boolean;
  onSetShowPaperTrades?: (next: boolean) => void;
  onOpenMonthlyReview?: (monthKey: string) => void;
  disableHotkeys?: boolean;
  onNewTradeOnDate: (isoDate: string) => void;
  onEditTrade: (trade: Trade) => void;
  onPartialExit: (trade: Trade) => void;
  onBuyback: (trade: Trade) => void;
  onCloseTrade: (trade: Trade) => void;
  onPreviewChart: (path: string) => void;
}

type CalendarTooltipState =
  | {
      kind: 'trade';
      x: number;
      y: number;
      segment: WeekBarSegment;
    }
  | {
      kind: 'execution';
      x: number;
      y: number;
      ticker: string;
      currency: string;
      pin: ExecutionPin;
    }
  | {
      kind: 'month';
      x: number;
      y: number;
      month: RecentMonthPnl;
    };

const MAX_VISIBLE_LANES = 4;
const LANE_HEIGHT_PX = 26;
const BAR_HEIGHT_PX = 22;
const CENTER_PANEL_INDEX = 2;
const PANEL_OFFSETS = [-2, -1, 0, 1, 2] as const;
const NOTES_STORAGE_KEY = 'apexswing_monthly_notes_v1';

function shiftYearMonth(year: number, monthIndex0: number, deltaMonths: number) {
  const dt = new Date(Date.UTC(year, monthIndex0 + deltaMonths, 1));
  return { year: dt.getUTCFullYear(), monthIndex0: dt.getUTCMonth() };
}
const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function readStoredNotes(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(NOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeStoredNotes(notes: Record<string, string>) {
  try {
    window.localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(notes));
  } catch {
    // Ignore storage quota errors
  }
}

const WEEKDAY_HEADERS_7D = [
  { label: 'Mon', weekend: false },
  { label: 'Tue', weekend: false },
  { label: 'Wed', weekend: false },
  { label: 'Thu', weekend: false },
  { label: 'Fri', weekend: false },
  { label: 'Sat', weekend: true },
  { label: 'Sun', weekend: true },
];
const WEEKDAY_HEADERS_5D = WEEKDAY_HEADERS_7D.slice(0, 5);

export function CalendarView({
  trades,
  portfolio,
  monthlyNotes = [],
  showExamples: controlledShowExamples,
  onSetShowExamples,
  showPaperTrades: controlledShowPaperTrades,
  onSetShowPaperTrades,
  onOpenMonthlyReview,
  disableHotkeys = false,
  onNewTradeOnDate,
  onEditTrade,
  onPartialExit,
  onBuyback,
  onCloseTrade,
  onPreviewChart,
}: CalendarViewProps) {
  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const initialDate = useMemo(() => {
    const [y, m] = todayIso.split('-').map(Number);
    return { year: y, monthIndex0: m - 1 };
  }, [todayIso]);

  const baseCurrency = portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD';
  const [viewYear, setViewYear] = useState(initialDate.year);
  const [viewMonth, setViewMonth] = useState(initialDate.monthIndex0);
  const [previewOffset, setPreviewOffset] = useState(0);
  const [slideDirection, setSlideDirection] = useState<'next' | 'prev' | null>(null);
  const [includeWeekends, setIncludeWeekends] = useState(true);
  const [colorMode, setColorMode] = useState<CalendarColorMode>('outcome');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'CLOSED'>('ALL');
  const [localShowExamples, setLocalShowExamples] = useState(false);
  const showExamples = controlledShowExamples ?? localShowExamples;
  const setShowExamples = onSetShowExamples ?? setLocalShowExamples;
  const [localShowPaperTrades, setLocalShowPaperTrades] = useState(false);
  const showPaperTrades = controlledShowPaperTrades ?? localShowPaperTrades;
  const setShowPaperTrades = onSetShowPaperTrades ?? setLocalShowPaperTrades;
  const [hoveredTradeId, setHoveredTradeId] = useState<number | null>(null);
  const [selectedTradeId, setSelectedTradeId] = useState<number | null>(null);
  const [expandedWeeks, setExpandedWeeks] = useState<Record<string, boolean>>({});
  const [sidebarTab, setSidebarTab] = useState<'trades' | 'insights'>('trades');
  const [notesByMonth, setNotesByMonth] = useState<Record<string, string>>(() => readStoredNotes());
  const [noteDraftState, setNoteDraftState] = useState<{ monthKey: string; value: string }>(() => ({
    monthKey: '',
    value: '',
  }));
  const [noteStatus, setNoteStatus] = useState<'idle' | 'saving' | 'saved' | 'local'>('idle');
  const [noteFocused, setNoteFocused] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [hoverTooltip, setHoverTooltip] = useState<CalendarTooltipState | null>(null);
  const [showMonthPicker, setShowMonthPicker] = useState(false);
  const [pickerYear, setPickerYear] = useState(initialDate.year);
  const [monthQuery, setMonthQuery] = useState('');

  const carouselRef = useRef<HTMLDivElement | null>(null);
  const monthPickerRef = useRef<HTMLDivElement | null>(null);
  const monthSearchInputRef = useRef<HTMLInputElement | null>(null);
  const isCommittingSwipeRef = useRef(false);
  const isRecenteringRef = useRef(false);
  const targetPanelRef = useRef(CENTER_PANEL_INDEX);
  const lastStepAtRef = useRef(0);
  const scrollFallbackTimerRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const serverSyncedNotesRef = useRef<Record<string, string>>({});
  const dirtyNoteMonthsRef = useRef<Set<string>>(new Set());
  const activeMonthKeyRef = useRef('');
  const noteDraftRef = useRef('');
  const prevMonthKeyRef = useRef('');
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

  const demoCount = useMemo(() => trades.filter((t) => t.is_demo).length, [trades]);
  const paperCount = useMemo(() => trades.filter((t) => t.is_paper && !t.is_demo).length, [trades]);
  const swingTargetUsd = portfolio?.metrics.swingTargetUsd ?? 27500;
  const swingTargetPct = portfolio?.metrics.swingTargetPct ?? 55;

  const rulesByMonth = useMemo(() => {
    const map: Record<string, string> = {};
    for (const n of monthlyNotes) {
      if (n.rule_to_carry_forward && n.rule_to_carry_forward.trim()) {
        map[n.month_key] = n.rule_to_carry_forward.trim();
      }
    }
    return map;
  }, [monthlyNotes]);

  const filteredTrades = useMemo(() => {
    return trades.filter((t) => {
      if (!showExamples && t.is_demo) return false;
      if (!showPaperTrades && t.is_paper) return false;
      if (statusFilter === 'ACTIVE' && t.status === 'CLOSED') return false;
      if (statusFilter === 'CLOSED' && t.status !== 'CLOSED') return false;
      return true;
    });
  }, [trades, showExamples, showPaperTrades, statusFilter]);

  const sectorColorMap = useMemo(() => buildSectorColorMap(filteredTrades), [filteredTrades]);

  // Memoized per-filter month cache so preloaded & visited months reuse identical objects in O(1)
  const monthPanelCache = useMemo(
    () => new Map<string, { monthData: CalendarMonthData; recentMonths: RecentMonthPnl[] }>(),
    [filteredTrades, includeWeekends, todayIso, swingTargetUsd, showExamples, showPaperTrades]
  );

  const getOrBuildMonthPanel = useCallback(
    (year: number, monthIndex0: number) => {
      const cacheKey = `${year}-${monthIndex0}`;
      const existing = monthPanelCache.get(cacheKey);
      if (existing) return existing;
      const built = {
        monthData: buildCalendarMonth(year, monthIndex0, filteredTrades, {
          includeWeekends,
          todayIso,
          swingTargetUsd,
          includeDemo: showExamples,
          includePaper: showPaperTrades,
        }),
        recentMonths: buildRecentMonthsPnl(year, monthIndex0, filteredTrades, 6, {
          includeDemo: showExamples,
          includePaper: showPaperTrades,
        }),
      };
      monthPanelCache.set(cacheKey, built);
      return built;
    },
    [monthPanelCache, filteredTrades, includeWeekends, todayIso, swingTargetUsd, showExamples, showPaperTrades]
  );

  const panels = useMemo(
    () =>
      PANEL_OFFSETS.map((offset) => {
        const { year, monthIndex0 } = shiftYearMonth(viewYear, viewMonth, offset);
        const cached = getOrBuildMonthPanel(year, monthIndex0);
        return {
          offset,
          year,
          monthIndex0,
          monthData: cached.monthData,
          recentMonths: cached.recentMonths,
        };
      }),
    [viewYear, viewMonth, getOrBuildMonthPanel]
  );

  // Quietly pre-warm the outer next/prev months (-3 and +3) so rapid continuous swipes stay instant
  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const offset of [-3, 3]) {
        const { year, monthIndex0 } = shiftYearMonth(viewYear, viewMonth, offset);
        getOrBuildMonthPanel(year, monthIndex0);
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [viewYear, viewMonth, getOrBuildMonthPanel]);

  const monthData = panels[CENTER_PANEL_INDEX].monthData;
  const noteDraft =
    noteDraftState.monthKey === monthData.monthKey
      ? noteDraftState.value
      : notesByMonth[monthData.monthKey] ?? '';

  const setNoteDraft = useCallback(
    (nextValue: string) => {
      setNoteDraftState({ monthKey: activeMonthKeyRef.current, value: nextValue });
    },
    []
  );

  const monthActivity = useMemo(
    () =>
      buildMonthActivityMap(filteredTrades, todayIso, {
        includeDemo: showExamples,
        includePaper: showPaperTrades,
      }),
    [filteredTrades, todayIso, showExamples, showPaperTrades]
  );

  const parsedMonthMatch = useMemo(
    () => parseMonthQuery(monthQuery, pickerYear),
    [monthQuery, pickerYear]
  );

  useEffect(() => {
    if (showMonthPicker) {
      setPickerYear(viewYear);
      setMonthQuery('');
      window.setTimeout(() => monthSearchInputRef.current?.focus(), 0);
    }
  }, [showMonthPicker, viewYear]);

  useEffect(() => {
    if (parsedMonthMatch && parsedMonthMatch.monthIndex0 === null) {
      setPickerYear(parsedMonthMatch.year);
    }
  }, [parsedMonthMatch]);

  useEffect(() => {
    if (!showMonthPicker) return;
    const handleOutside = (e: MouseEvent) => {
      if (monthPickerRef.current && !monthPickerRef.current.contains(e.target as Node)) {
        setShowMonthPicker(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (!disableHotkeys && e.key === 'Escape') {
        setShowMonthPicker(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [showMonthPicker, disableHotkeys]);

  // Keep refs synced for flush-on-month-switch & async status guards
  activeMonthKeyRef.current = monthData.monthKey;
  noteDraftRef.current = noteDraft;

  const persistMonthlyNote = useCallback(async (monthKey: string, content: string) => {
    const lastServerVal = serverSyncedNotesRef.current[monthKey];
    if (lastServerVal !== undefined && content === lastServerVal) {
      dirtyNoteMonthsRef.current.delete(monthKey);
      return;
    }

    dirtyNoteMonthsRef.current.add(monthKey);
    setNotesByMonth((prev) => {
      if ((prev[monthKey] ?? '') === content) return prev;
      const next = { ...prev, [monthKey]: content };
      writeStoredNotes(next);
      return next;
    });
    if (activeMonthKeyRef.current === monthKey) {
      setNoteStatus('saving');
    }
    try {
      await api.saveMonthlyNote(monthKey, content);
      serverSyncedNotesRef.current[monthKey] = content;
      dirtyNoteMonthsRef.current.delete(monthKey);
      if (activeMonthKeyRef.current === monthKey) {
        setNoteStatus('saved');
      }
    } catch {
      if (activeMonthKeyRef.current === monthKey) {
        setNoteStatus('local');
      }
    }
  }, []);

  // Hydrate monthly reflection notes from SQLite API on mount (without overwriting dirty edits)
  useEffect(() => {
    let active = true;
    api
      .getMonthlyNotes()
      .then((rows) => {
        if (!active || !Array.isArray(rows)) return;
        setNotesByMonth((prev) => {
          const merged = { ...prev };
          for (const row of rows) {
            if (row && typeof row.month_key === 'string') {
              const serverContent = row.content ?? '';
              serverSyncedNotesRef.current[row.month_key] = serverContent;
              if (!dirtyNoteMonthsRef.current.has(row.month_key)) {
                merged[row.month_key] = serverContent;
              }
            }
          }
          writeStoredNotes(merged);
          if (
            !dirtyNoteMonthsRef.current.has(activeMonthKeyRef.current) &&
            !noteFocused
          ) {
            setNoteDraftState({
              monthKey: activeMonthKeyRef.current,
              value: merged[activeMonthKeyRef.current] ?? '',
            });
          }
          return merged;
        });
      })
      .catch(() => {
        // Backend may not be restarted yet; localStorage fallback handles persistence cleanly
      });
    return () => {
      active = false;
    };
  }, []);

  // Flush dirty note and cleanly reset draft/focus when switching months
  useEffect(() => {
    const prevKey = prevMonthKeyRef.current;
    if (prevKey && prevKey !== monthData.monthKey) {
      const prevStored = notesByMonth[prevKey] ?? '';
      if (noteDraftRef.current !== prevStored || dirtyNoteMonthsRef.current.has(prevKey)) {
        void persistMonthlyNote(prevKey, noteDraftRef.current);
      }
    }
    prevMonthKeyRef.current = monthData.monthKey;
    setNoteFocused(false);
    setNoteDraftState({
      monthKey: monthData.monthKey,
      value: notesByMonth[monthData.monthKey] ?? '',
    });
    setNoteStatus('idle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthData.monthKey]);

  const selectedTrade = useMemo(
    () => (selectedTradeId !== null ? trades.find((t) => t.id === selectedTradeId) ?? null : null),
    [trades, selectedTradeId]
  );

  const currentMonthLabel = useMemo(
    () => getMonthLabel(initialDate.year, initialDate.monthIndex0),
    [initialDate.year, initialDate.monthIndex0]
  );

  useEffect(() => {
    if (isDragging || selectedTradeId !== null) {
      setHoverTooltip(null);
    }
  }, [isDragging, selectedTradeId]);

  useEffect(() => {
    if (!selectedTrade || disableHotkeys) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedTradeId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedTrade, disableHotkeys]);

  const navigateToMonth = useCallback(
    (targetYear: number, targetMonth: number) => {
      const currentTotal = viewYear * 12 + viewMonth;
      const targetTotal = targetYear * 12 + targetMonth;
      const delta = targetTotal - currentTotal;
      const el = carouselRef.current;
      const w = el?.clientWidth ?? 0;

      if (delta === 0) {
        if (el && w > 0) {
          targetPanelRef.current = CENTER_PANEL_INDEX;
          el.scrollTo({ left: CENTER_PANEL_INDEX * w, behavior: 'smooth' });
        }
        setPreviewOffset(0);
        return;
      }

      // If target month is already preloaded in the 5-panel carousel, glide directly to it
      if (Math.abs(delta) <= 2 && el && w > 0) {
        const nextPanel = CENTER_PANEL_INDEX + delta;
        targetPanelRef.current = nextPanel;
        setSlideDirection(null);
        el.scrollTo({ left: nextPanel * w, behavior: 'smooth' });
        return;
      }

      setPreviewOffset(0);
      setSlideDirection(delta > 0 ? 'next' : 'prev');
      setViewYear(targetYear);
      setViewMonth(targetMonth);
    },
    [viewYear, viewMonth]
  );

  const stepByMonthsImmediate = useCallback(
    (delta: number) => {
      const next = shiftYearMonth(viewYear, viewMonth, delta);
      // Reset previewOffset in the exact same React render batch to prevent 1-frame overshoot/flicker
      setPreviewOffset(0);
      setViewYear(next.year);
      setViewMonth(next.monthIndex0);
    },
    [viewYear, viewMonth]
  );

  const stepSmoothOrImmediate = useCallback(
    (dir: -1 | 1) => {
      const el = carouselRef.current;
      const w = el?.clientWidth ?? 0;
      const now = performance.now();
      if (el && w > 0) {
        const recentStep = now - lastStepAtRef.current < 650;
        const basePanel =
          recentStep || Math.abs(el.scrollLeft - targetPanelRef.current * w) <= w * 0.6
            ? targetPanelRef.current
            : Math.max(0, Math.min(4, Math.round(el.scrollLeft / w)));
        const nextPanel = basePanel + dir;
        lastStepAtRef.current = now;
        if (nextPanel >= 0 && nextPanel <= 4) {
          targetPanelRef.current = nextPanel;
          setSlideDirection(null);
          el.scrollTo({ left: nextPanel * w, behavior: 'smooth' });
          return;
        }
        const delta = basePanel - CENTER_PANEL_INDEX + dir;
        setSlideDirection(dir > 0 ? 'next' : 'prev');
        stepByMonthsImmediate(delta);
        return;
      }
      setSlideDirection(dir > 0 ? 'next' : 'prev');
      stepByMonthsImmediate(dir);
    },
    [stepByMonthsImmediate]
  );

  const goPrevMonth = useCallback(() => {
    stepSmoothOrImmediate(-1);
  }, [stepSmoothOrImmediate]);

  const goNextMonth = useCallback(() => {
    stepSmoothOrImmediate(1);
  }, [stepSmoothOrImmediate]);

  const goToday = useCallback(() => {
    navigateToMonth(initialDate.year, initialDate.monthIndex0);
  }, [navigateToMonth, initialDate.year, initialDate.monthIndex0]);

  const navActionsRef = useRef({
    goPrevMonth,
    goNextMonth,
    goToday,
    stepByMonthsImmediate,
  });
  useEffect(() => {
    navActionsRef.current = {
      goPrevMonth,
      goNextMonth,
      goToday,
      stepByMonthsImmediate,
    };
  }, [goPrevMonth, goNextMonth, goToday, stepByMonthsImmediate]);

  const recenterCarousel = useCallback(() => {
    const el = carouselRef.current;
    if (!el) return;
    const w = el.clientWidth;
    if (w <= 0) return;
    const centerLeft = w * CENTER_PANEL_INDEX;
    if (Math.abs(el.scrollLeft - centerLeft) < 0.5) return;
    isRecenteringRef.current = true;
    el.style.scrollSnapType = 'none';
    el.scrollLeft = centerLeft;
    void el.offsetWidth;
    el.style.scrollSnapType = 'x mandatory';
    window.requestAnimationFrame(() => {
      isRecenteringRef.current = false;
    });
  }, []);

  // Recenter synchronously after every month change so the swap is invisible
  useLayoutEffect(() => {
    recenterCarousel();
    isCommittingSwipeRef.current = false;
    targetPanelRef.current = CENTER_PANEL_INDEX;
  }, [viewYear, viewMonth, recenterCarousel]);

  // Keep centered on container resize
  useEffect(() => {
    const el = carouselRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!mouseDragRef.current.active) {
        recenterCarousel();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [recenterCarousel]);

  // Commit adjacent month(s) when native scroll-snap settles off the center panel
  useEffect(() => {
    const el = carouselRef.current;
    if (!el) return;

    const commitIfSettled = () => {
      if (isCommittingSwipeRef.current || mouseDragRef.current.active) return;
      const w = el.clientWidth;
      if (w <= 0) return;
      const rawIdx = el.scrollLeft / w;
      const nearestIdx = Math.max(0, Math.min(4, Math.round(rawIdx)));
      if (Math.abs(rawIdx - nearestIdx) <= 0.15 && nearestIdx !== CENTER_PANEL_INDEX) {
        const delta = nearestIdx - CENTER_PANEL_INDEX;
        isCommittingSwipeRef.current = true;
        setSlideDirection(null);
        navActionsRef.current.stepByMonthsImmediate(delta);
      }
    };

    const handleScroll = () => {
      const w = el.clientWidth;
      if (isRecenteringRef.current && w > 0 && Math.abs(el.scrollLeft - CENTER_PANEL_INDEX * w) < 2) {
        isRecenteringRef.current = false;
        return;
      }
      setHoverTooltip(null);
      if (w > 0) {
        const ratio = el.scrollLeft / w;
        const nextPreview = Math.max(-2, Math.min(2, Math.round(ratio) - CENTER_PANEL_INDEX));
        setPreviewOffset((prev) => (prev === nextPreview ? prev : nextPreview));

        const delayMs = ratio <= 0.05 || ratio >= 3.95 ? 45 : 70;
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
  }, []);

  // Keyboard navigation (ArrowLeft, ArrowRight, T for Today)
  useEffect(() => {
    if (disableHotkeys || selectedTrade !== null || showMonthPicker) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navActionsRef.current.goPrevMonth();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        navActionsRef.current.goNextMonth();
      } else if (e.key === 't' || e.key === 'T') {
        navActionsRef.current.goToday();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [disableHotkeys, selectedTrade, showMonthPicker]);

  // Mouse-only click-and-drag (touchpad & touch use native browser scroll-snap)
  const handleMouseDragDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea')) return;
    const el = carouselRef.current;
    if (!el) return;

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
      const basePanel = w > 0 ? Math.max(0, Math.min(4, Math.round(st.startScrollLeft / w))) : CENTER_PANEL_INDEX;
      const velocity = Math.abs(dx) / Math.max(1, elapsedMs);
      let targetPanel = basePanel;
      if (e.type === 'pointerup') {
        if (dx >= 60 || (dx >= 28 && velocity >= 0.45)) {
          targetPanel = Math.max(0, basePanel - 1);
        } else if (dx <= -60 || (dx <= -28 && velocity >= 0.45)) {
          targetPanel = Math.min(4, basePanel + 1);
        }
      }
      targetPanelRef.current = targetPanel;
      setIsDragging(false);
      if (w > 0) {
        const targetLeft = targetPanel * w;
        if (Math.abs(el.scrollLeft - targetLeft) < 2) {
          if (targetPanel !== CENTER_PANEL_INDEX) {
            isCommittingSwipeRef.current = true;
            setSlideDirection(null);
            navActionsRef.current.stepByMonthsImmediate(targetPanel - CENTER_PANEL_INDEX);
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

  const displayedPanel = panels[CENTER_PANEL_INDEX + previewOffset] ?? panels[CENTER_PANEL_INDEX];
  const displayedMonthData = displayedPanel.monthData;

  const displayedTarget = useMemo(
    () => ({ year: displayedPanel.year, monthIndex0: displayedPanel.monthIndex0 }),
    [displayedPanel.year, displayedPanel.monthIndex0]
  );

  const displayedMonthLabel = displayedMonthData.monthLabel;

  const isViewingCurrentMonth =
    displayedTarget.year === initialDate.year &&
    displayedTarget.monthIndex0 === initialDate.monthIndex0;

  const dayHeaders = includeWeekends ? WEEKDAY_HEADERS_7D : WEEKDAY_HEADERS_5D;
  const colCount = dayHeaders.length;

  return (
    <div className="space-y-4">
      {/* Top Calendar Toolbar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-xl p-3">
        {/* Month Switcher + Jump/Search Popover */}
        <div ref={monthPickerRef} className="relative flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
            <button
              type="button"
              onClick={goPrevMonth}
              className="rounded-md p-1.5 text-[#A1A1AA] transition-colors hover:bg-white/[0.08] hover:text-[#F5F5F7]"
              title="Previous Month"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowMonthPicker((open) => !open)}
              className="inline-flex min-w-[152px] items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-center text-sm font-semibold tracking-tight text-[#F5F5F7] transition-colors hover:bg-white/[0.08]"
              title="Search or jump to any month & year"
            >
              <span>{displayedMonthLabel}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-[#8E8E93] transition-transform ${
                  showMonthPicker ? 'rotate-180 text-[#F5F5F7]' : ''
                }`}
              />
            </button>
            <button
              type="button"
              onClick={goNextMonth}
              className="rounded-md p-1.5 text-[#A1A1AA] transition-colors hover:bg-white/[0.08] hover:text-[#F5F5F7]"
              title="Next Month"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={goToday}
            disabled={isViewingCurrentMonth}
            className="btn-pro-ghost px-2.5 py-1.5 text-xs"
          >
            Today
          </button>

          {showMonthPicker && (
            <div className="glass-modal absolute left-0 top-full z-40 mt-2 w-[300px] rounded-xl p-3">
              {/* Search / Jump Input */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#636366]" />
                <input
                  ref={monthSearchInputRef}
                  type="text"
                  value={monthQuery}
                  onChange={(e) => setMonthQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && parsedMonthMatch) {
                      if (parsedMonthMatch.monthIndex0 !== null) {
                        navigateToMonth(parsedMonthMatch.year, parsedMonthMatch.monthIndex0);
                        setShowMonthPicker(false);
                      } else {
                        setPickerYear(parsedMonthMatch.year);
                      }
                    }
                  }}
                  placeholder="Jump (e.g. Mar 2024, 11.2023, 2022)..."
                  className="glass-input w-full rounded-lg py-1.5 pl-8 pr-2.5 text-xs"
                />
              </div>

              {parsedMonthMatch && parsedMonthMatch.monthIndex0 !== null && (
                <button
                  type="button"
                  onClick={() => {
                    navigateToMonth(parsedMonthMatch.year, parsedMonthMatch.monthIndex0!);
                    setShowMonthPicker(false);
                  }}
                  className="mt-2 flex w-full items-center justify-between rounded-lg border border-white/[0.12] bg-white/[0.07] px-2.5 py-1.5 text-xs font-medium text-[#F5F5F7] transition-colors hover:bg-white/[0.12]"
                >
                  <span>Jump to {parsedMonthMatch.label}</span>
                  <span className="text-[11px] text-[#A1A1AA]">↵</span>
                </button>
              )}

              {/* Year Stepper + Active Year Chips */}
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPickerYear((y) => y - 1)}
                  className="rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-[#A1A1AA] transition-colors hover:bg-white/[0.1] hover:text-[#F5F5F7]"
                  title="Previous Year"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="text-xs font-semibold tracking-tight text-[#F5F5F7] tabular-nums">
                  {pickerYear}
                </span>
                <button
                  type="button"
                  onClick={() => setPickerYear((y) => y + 1)}
                  className="rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-[#A1A1AA] transition-colors hover:bg-white/[0.1] hover:text-[#F5F5F7]"
                  title="Next Year"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {monthActivity.years.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {monthActivity.years.map((yr) => (
                    <button
                      key={yr}
                      type="button"
                      onClick={() => setPickerYear(yr)}
                      className={`rounded-md px-2 py-0.5 text-[10px] font-medium tabular-nums transition-colors ${
                        pickerYear === yr
                          ? 'bg-white/[0.14] text-[#F5F5F7]'
                          : 'bg-white/[0.04] text-[#8E8E93] hover:bg-white/[0.08] hover:text-[#F5F5F7]'
                      }`}
                    >
                      {yr}
                    </button>
                  ))}
                </div>
              )}

              {/* 12-Month Grid */}
              <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                {SHORT_MONTH_NAMES.map((mName, mIdx) => {
                  const key = `${pickerYear}-${String(mIdx + 1).padStart(2, '0')}`;
                  const act = monthActivity.byMonth.get(key);
                  const isViewed = viewYear === pickerYear && viewMonth === mIdx;
                  const isRealToday =
                    initialDate.year === pickerYear && initialDate.monthIndex0 === mIdx;

                  let dotClass = '';
                  if (act && act.closedCount > 0) {
                    dotClass = act.realizedPnlUsd >= 0 ? 'bg-[#30D158]' : 'bg-[#FF453A]';
                  } else if (act && act.activeCount > 0) {
                    dotClass = 'bg-[#64D2FF]';
                  } else if (act && act.hasTrades) {
                    dotClass = 'bg-[#A1A1AA]';
                  }

                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        navigateToMonth(pickerYear, mIdx);
                        setShowMonthPicker(false);
                      }}
                      className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-all ${
                        isViewed
                          ? 'border-white/25 bg-white/[0.14] text-[#F5F5F7]'
                          : 'border-white/[0.06] bg-white/[0.03] text-[#D4D4D8] hover:border-white/15 hover:bg-white/[0.08]'
                      }`}
                    >
                      <span>{mName}</span>
                      <span className="flex items-center gap-1">
                        {dotClass && <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />}
                        {isRealToday && !dotClass && (
                          <span className="h-1.5 w-1.5 rounded-full border border-white/70" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Quick Footer Row */}
              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-white/[0.08] pt-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    goToday();
                    setShowMonthPicker(false);
                  }}
                  className="font-medium text-[#A1A1AA] transition-colors hover:text-[#F5F5F7]"
                >
                  Today
                </button>

                <div className="flex items-center gap-2.5">
                  {monthActivity.earliest && (
                    <button
                      type="button"
                      onClick={() => {
                        navigateToMonth(
                          monthActivity.earliest!.year,
                          monthActivity.earliest!.monthIndex0
                        );
                        setShowMonthPicker(false);
                      }}
                      className="text-[#8E8E93] transition-colors hover:text-[#F5F5F7]"
                      title={`Jump to earliest trade (${monthActivity.earliest.label})`}
                    >
                      Earliest
                    </button>
                  )}
                  {monthActivity.latest && (
                    <button
                      type="button"
                      onClick={() => {
                        navigateToMonth(
                          monthActivity.latest!.year,
                          monthActivity.latest!.monthIndex0
                        );
                        setShowMonthPicker(false);
                      }}
                      className="text-[#8E8E93] transition-colors hover:text-[#F5F5F7]"
                      title={`Jump to latest trade (${monthActivity.latest.label})`}
                    >
                      Latest
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* 7d / 5d Grid Mode */}
          <div
            className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5"
            title="Switch between full week (Mon–Sun) and US trading week (Mon–Fri)"
          >
            <button
              type="button"
              onClick={() => setIncludeWeekends(true)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                includeWeekends
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              7d
            </button>
            <button
              type="button"
              onClick={() => setIncludeWeekends(false)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                !includeWeekends
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              5d
            </button>
          </div>

          {/* Color-By Switcher */}
          <div className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
            {(
              [
                { id: 'outcome', label: 'Outcome' },
                { id: 'sector', label: 'Sector' },
                { id: 'entry_line', label: 'Entry Line' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setColorMode(opt.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-all ${
                  colorMode === opt.id
                    ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                    : 'text-[#8E8E93] hover:text-[#F5F5F7]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Status Filter */}
          <select
            aria-label="Filter trades by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">All Trades</option>
            <option value="ACTIVE">Open / Partial</option>
            <option value="CLOSED">Closed Only</option>
          </select>

          {paperCount > 0 && (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#A78BFA]/25 bg-[#A78BFA]/[0.07] px-2.5 py-1.5 text-xs text-[#E9D5FF] hover:border-[#A78BFA]/45">
              <input
                type="checkbox"
                checked={showPaperTrades}
                onChange={(e) => setShowPaperTrades(e.target.checked)}
                className="accent-[#A78BFA]"
              />
              <span>Show Paper ({paperCount})</span>
            </label>
          )}

          {demoCount > 0 && (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1.5 text-xs text-[#D4D4D8] hover:border-white/20">
              <input
                type="checkbox"
                checked={showExamples}
                onChange={(e) => setShowExamples(e.target.checked)}
                className="accent-white"
              />
              <span>Show Examples ({demoCount})</span>
            </label>
          )}
        </div>
      </div>

      {/* Color & Execution Pin Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-[#8E8E93]">
        <div className="flex flex-wrap items-center gap-3">
          {colorMode === 'outcome' && (
            <>
              <LegendDot color="#30D158" label="Closed Win" />
              <LegendDot color="#FF453A" label="Closed Loss / Alert" />
              <LegendDot color="#64D2FF" label="Active Swing" />
            </>
          )}
          {colorMode === 'sector' &&
            Array.from(sectorColorMap.entries()).map(([sector, color]) => (
              <LegendDot key={sector} color={color} label={sector} />
            ))}
          {colorMode === 'entry_line' && (
            <>
              <LegendDot color="#30D158" label={ENTRY_LINE_LABELS.HTF_LTF_CONFLUENCE.short} />
              <LegendDot color="#E5B84B" label={ENTRY_LINE_LABELS.HTF_MIN.short} />
              <LegendDot color="#FF453A" label={ENTRY_LINE_LABELS.SAFE_LINE.short} />
              <LegendDot color="#64D2FF" label={ENTRY_LINE_LABELS.LTF_ONLY.short} />
            </>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rotate-45 bg-[#E5B84B]" />
            Partial Exit
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rotate-45 bg-[#64D2FF]" />
            EMA Buyback
          </span>
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#64D2FF]" />
            Live Today
          </span>
          <span className="hidden text-[#636366] md:inline">
            · Swipe, drag, or ← → to browse months
          </span>
        </div>
      </div>

      {/* Empty Month Quick-Jump Helper (tracks displayed month immediately while swiping) */}
      {displayedMonthData.summary.overlappingCount === 0 && (
        <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-[#A1A1AA]">
            <CalendarDays className="h-4 w-4 text-[#8E8E93]" />
            <span>No swings overlap {displayedMonthData.monthLabel} under the current filters.</span>
          </div>
          <div className="flex items-center gap-2">
            {!isViewingCurrentMonth && (
              <button
                type="button"
                onClick={goToday}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                Jump to Current Month ({currentMonthLabel})
              </button>
            )}
            <button
              type="button"
              onClick={() => onNewTradeOnDate(`${displayedMonthData.monthKey}-01`)}
              className="btn-pro-primary px-3 py-1.5 text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              Log Trade
            </button>
          </div>
        </div>
      )}

      {/* Native 5-Panel Scroll-Snap Apple Calendar Carousel */}
      <div
        ref={carouselRef}
        onPointerDown={handleMouseDragDown}
        onPointerMove={handleMouseDragMove}
        onPointerUp={handleMouseDragEnd}
        onPointerCancel={handleMouseDragEnd}
        onClickCapture={handleClickCapture}
        className={`glass-panel calendar-snap-scroller flex items-start rounded-xl ${
          isDragging ? 'cursor-grabbing select-none' : ''
        }`}
      >
        {panels.map((p) => {
          const isCurr = p.offset === 0;
          return (
            <CalendarMonthPanel
              key={p.monthData.monthKey}
              monthData={p.monthData}
              recentMonths={p.recentMonths}
              isCurrentPanel={isCurr}
              slideDirection={isCurr ? slideDirection : null}
              includeWeekends={includeWeekends}
              showExamples={showExamples}
              showPaperTrades={showPaperTrades}
              monthRule={rulesByMonth[p.monthData.monthKey] || ''}
              onOpenMonthlyReview={onOpenMonthlyReview}
              dayHeaders={dayHeaders}
              colCount={colCount}
              colorMode={colorMode}
              sectorColorMap={sectorColorMap}
              swingTargetUsd={swingTargetUsd}
              swingTargetPct={swingTargetPct}
              baseCurrency={baseCurrency}
              expandedWeeks={expandedWeeks}
              setExpandedWeeks={setExpandedWeeks}
              hoveredTradeId={hoveredTradeId}
              setHoveredTradeId={setHoveredTradeId}
              selectedTradeId={selectedTradeId}
              setSelectedTradeId={setSelectedTradeId}
              setHoverTooltip={setHoverTooltip}
              onNewTradeOnDate={onNewTradeOnDate}
              sidebarTab={sidebarTab}
              setSidebarTab={setSidebarTab}
              noteDraft={isCurr ? noteDraft : notesByMonth[p.monthData.monthKey] ?? ''}
              setNoteDraft={setNoteDraft}
              noteStatus={isCurr ? noteStatus : 'idle'}
              noteFocused={isCurr ? noteFocused : false}
              setNoteFocused={setNoteFocused}
              onPersistNote={persistMonthlyNote}
              onNavigateMonth={navigateToMonth}
            />
          );
        })}
      </div>

      {/* Apple Pro Floating Tooltip Card */}
      {hoverTooltip && !isDragging && (
        <CalendarHoverTooltipCard tooltip={hoverTooltip} baseCurrency={baseCurrency} />
      )}

      {/* Slide-Over Trade Inspector Drawer */}
      {selectedTrade && (
        <TradeInspectorDrawer
          trade={selectedTrade}
          baseCurrency={baseCurrency}
          onClose={() => setSelectedTradeId(null)}
          onEdit={() => onEditTrade(selectedTrade)}
          onPartialExit={() => onPartialExit(selectedTrade)}
          onBuyback={() => onBuyback(selectedTrade)}
          onCloseTrade={() => onCloseTrade(selectedTrade)}
          onPreviewChart={onPreviewChart}
        />
      )}
    </div>
  );
}

interface CalendarMonthPanelProps {
  monthData: CalendarMonthData;
  recentMonths: RecentMonthPnl[];
  isCurrentPanel: boolean;
  slideDirection: 'next' | 'prev' | null;
  includeWeekends: boolean;
  showExamples: boolean;
  showPaperTrades: boolean;
  monthRule: string;
  onOpenMonthlyReview?: (monthKey: string) => void;
  dayHeaders: Array<{ label: string; weekend: boolean }>;
  colCount: number;
  colorMode: CalendarColorMode;
  sectorColorMap: Map<string, string>;
  swingTargetUsd: number;
  swingTargetPct: number;
  baseCurrency: string;
  expandedWeeks: Record<string, boolean>;
  setExpandedWeeks: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  hoveredTradeId: number | null;
  setHoveredTradeId: React.Dispatch<React.SetStateAction<number | null>>;
  selectedTradeId: number | null;
  setSelectedTradeId: React.Dispatch<React.SetStateAction<number | null>>;
  setHoverTooltip: React.Dispatch<React.SetStateAction<CalendarTooltipState | null>>;
  onNewTradeOnDate: (isoDate: string) => void;
  sidebarTab: 'trades' | 'insights';
  setSidebarTab: React.Dispatch<React.SetStateAction<'trades' | 'insights'>>;
  noteDraft: string;
  setNoteDraft: (value: string) => void;
  noteStatus: 'idle' | 'saving' | 'saved' | 'local';
  noteFocused: boolean;
  setNoteFocused: React.Dispatch<React.SetStateAction<boolean>>;
  onPersistNote: (monthKey: string, content: string) => Promise<void>;
  onNavigateMonth: (year: number, monthIndex0: number) => void;
}

const CalendarMonthPanel = memo(function CalendarMonthPanel({
  monthData,
  recentMonths,
  isCurrentPanel,
  slideDirection,
  includeWeekends,
  showExamples,
  showPaperTrades,
  monthRule,
  onOpenMonthlyReview,
  dayHeaders,
  colCount,
  colorMode,
  sectorColorMap,
  swingTargetUsd,
  swingTargetPct,
  baseCurrency,
  expandedWeeks,
  setExpandedWeeks,
  hoveredTradeId,
  setHoveredTradeId,
  selectedTradeId,
  setSelectedTradeId,
  setHoverTooltip,
  onNewTradeOnDate,
  sidebarTab,
  setSidebarTab,
  noteDraft,
  setNoteDraft,
  noteStatus,
  noteFocused,
  setNoteFocused,
  onPersistNote,
  onNavigateMonth,
}: CalendarMonthPanelProps) {
  const { blurPnl } = usePrivacy();

  return (
    <div
      className={`calendar-snap-panel flex flex-col lg:flex-row lg:items-stretch ${
        isCurrentPanel && slideDirection === 'next'
          ? 'calendar-slide-next'
          : isCurrentPanel && slideDirection === 'prev'
          ? 'calendar-slide-prev'
          : ''
      }`}
    >
      {/* Left: Day-of-Week Header + Week Rows */}
      <div className="min-w-0 flex-1">
        {/* Day-of-Week Header */}
        <div
          className={`grid border-b border-white/[0.08] bg-white/[0.025] divide-x divide-white/[0.06] ${
            includeWeekends ? 'grid-cols-7' : 'grid-cols-5'
          }`}
        >
          {dayHeaders.map((dh) => (
            <div
              key={dh.label}
              className={`px-2.5 py-2 text-[11px] font-medium uppercase tracking-wider sm:px-3 ${
                dh.weekend ? 'bg-white/[0.015] text-[#636366]' : 'text-[#8E8E93]'
              }`}
            >
              {dh.label}
            </div>
          ))}
        </div>

        {/* Week Rows */}
        <div className="divide-y divide-white/[0.08]">
          {monthData.weeks.map((week) => {
            const isExpanded = Boolean(expandedWeeks[week.weekKey]);
            const hasOverflow = week.laneCount > MAX_VISIBLE_LANES;
            const visibleLaneCount = isExpanded
              ? week.laneCount
              : Math.min(week.laneCount, MAX_VISIBLE_LANES);
            const hiddenCount = Math.max(0, week.laneCount - MAX_VISIBLE_LANES);
            const visibleSegments = isExpanded
              ? week.segments
              : week.segments.filter((seg) => seg.lane < MAX_VISIBLE_LANES);

            const rowMinHeight = Math.max(
              118,
              34 + visibleLaneCount * LANE_HEIGHT_PX + (hasOverflow ? 24 : 10)
            );

            return (
              <div
                key={week.weekKey}
                className="relative"
                style={{ minHeight: `${rowMinHeight}px` }}
              >
                {/* Background Day Cells */}
                <div
                  style={{ minHeight: `${rowMinHeight}px` }}
                  className={`grid divide-x divide-white/[0.06] ${
                    includeWeekends ? 'grid-cols-7' : 'grid-cols-5'
                  }`}
                >
                  {week.visibleDays.map((day) => (
                    <div
                      key={day.iso}
                      className={`group relative flex flex-col justify-between p-1.5 transition-colors hover:bg-white/[0.025] ${
                        day.isWeekend ? 'bg-white/[0.015]' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-medium tabular-nums ${
                            day.isToday
                              ? 'bg-[#F5F5F7] font-semibold text-[#0A0A0C] shadow-sm'
                              : day.inCurrentMonth
                              ? day.isWeekend
                                ? 'text-[#8E8E93]'
                                : 'text-[#D4D4D8]'
                              : 'text-[#48484A]'
                          }`}
                        >
                          {day.dayOfMonth}
                        </span>

                        <button
                          type="button"
                          onClick={() => onNewTradeOnDate(day.iso)}
                          className="flex h-5 w-5 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.06] text-[#A1A1AA] opacity-0 transition-all hover:border-white/25 hover:bg-white/[0.14] hover:text-[#F5F5F7] group-hover:opacity-100 focus:opacity-100"
                          title={`Log new trade on ${formatDateEu(day.iso)}`}
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Spanning Multi-Day Trade Pills */}
                <div className="pointer-events-none absolute inset-x-0 top-8 bottom-1">
                  {visibleSegments.map((seg) => (
                    <TradeSpanPill
                      key={`${week.weekKey}-${seg.trade.id}`}
                      segment={seg}
                      colCount={colCount}
                      colorMode={colorMode}
                      sectorColorMap={sectorColorMap}
                      isHovered={hoveredTradeId === seg.trade.id}
                      isDimmed={hoveredTradeId !== null && hoveredTradeId !== seg.trade.id}
                      isSelected={selectedTradeId === seg.trade.id}
                      onHover={setHoveredTradeId}
                      onSelect={(id) =>
                        setSelectedTradeId((prev) => (prev === id ? null : id))
                      }
                      onTooltipChange={setHoverTooltip}
                    />
                  ))}

                  {hasOverflow && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedWeeks((prev) => ({
                          ...prev,
                          [week.weekKey]: !prev[week.weekKey],
                        }))
                      }
                      style={{ top: `${visibleLaneCount * LANE_HEIGHT_PX}px` }}
                      className="pointer-events-auto absolute left-2 rounded-md border border-white/[0.08] bg-[#16161a]/90 px-2 py-0.5 text-[10px] font-medium text-[#A1A1AA] transition-colors hover:border-white/20 hover:text-[#F5F5F7]"
                    >
                      {isExpanded
                        ? 'Show fewer'
                        : `+${hiddenCount} more lane${hiddenCount > 1 ? 's' : ''}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Unified 3-Zone Monthly P&L & Summary Rail */}
      <aside className="flex w-full shrink-0 flex-col justify-between gap-3.5 border-t border-white/[0.08] bg-white/[0.015] p-3.5 lg:w-[256px] lg:border-l lg:border-t-0">
        {/* Zone 1: Always-Visible Hero Summary */}
        <div className="space-y-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium uppercase tracking-wider text-[#636366]">
                Monthly P&amp;L
              </span>
              {monthData.summary.closedCount > 0 && (
                <span
                  title={`Avg ${monthData.summary.avgR >= 0 ? '+' : ''}${monthData.summary.avgR.toFixed(2)}R across ${monthData.summary.closedCount} closed`}
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                    monthData.summary.netR >= 0
                      ? 'border-[#30D158]/30 bg-[#30D158]/10 text-[#30D158]'
                      : 'border-[#FF453A]/30 bg-[#FF453A]/10 text-[#FF6961]'
                  }`}
                >
                  {monthData.summary.netR >= 0
                    ? `+${monthData.summary.netR.toFixed(1)}R`
                    : `${monthData.summary.netR.toFixed(1)}R`}
                </span>
              )}
            </div>

            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span
                className={`text-xl font-semibold tracking-tight tabular-nums ${
                  monthData.summary.closedCount === 0
                    ? 'text-[#636366]'
                    : monthData.summary.realizedPnlUsd >= 0
                    ? 'text-[#30D158]'
                    : 'text-[#FF453A]'
                }`}
              >
                {monthData.summary.closedCount > 0 ? (
                  <span className={getBlurClass(blurPnl, 'hero')}>
                    {formatMoney(monthData.summary.realizedPnlUsd, baseCurrency, true)}
                  </span>
                ) : (
                  '—'
                )}
              </span>
              <span className="text-[11px] text-[#636366] tabular-nums">
                {monthData.summary.closedCount} closed
              </span>
            </div>

            {monthData.summary.activeTradesInMonth.length > 0 && (
              <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums">
                <span className="text-[#8E8E93]">Open Projected</span>
                <span
                  className={`font-medium ${
                    monthData.summary.activeUnrealizedPnlUsd >= 0
                      ? 'text-[#30D158]'
                      : 'text-[#FF453A]'
                  } ${getBlurClass(blurPnl, 'sm')}`}
                >
                  {formatMoney(monthData.summary.activeUnrealizedPnlUsd, baseCurrency, true)}
                </span>
              </div>
            )}
          </div>

          {/* Compact 2-Column Progress Bars: Win Rate + Peak Pool */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <div className="flex items-center justify-between text-[10px] tabular-nums">
                <span className="text-[#8E8E93]">Win Rate</span>
                <span className="font-semibold text-[#F5F5F7]">
                  {monthData.summary.closedCount > 0
                    ? `${monthData.summary.winRatePct}%`
                    : '—'}
                </span>
              </div>
              <div className="mt-1 flex h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                {monthData.summary.closedCount > 0 && (
                  <>
                    <div
                      className="h-full bg-[#30D158]"
                      style={{ width: `${monthData.summary.winRatePct}%` }}
                    />
                    <div
                      className="h-full bg-[#FF453A]/70"
                      style={{ width: `${100 - monthData.summary.winRatePct}%` }}
                    />
                  </>
                )}
              </div>
              <div className="mt-0.5 text-[10px] text-[#636366] tabular-nums">
                {monthData.summary.closedCount > 0
                  ? `${monthData.summary.winCount}W / ${monthData.summary.closedCount - monthData.summary.winCount}L`
                  : 'No exits'}
              </div>
            </div>

            <div
              title={`Peak deployed: ${formatMoney(monthData.summary.peakDeployedUsd, baseCurrency)} of ${formatMoney(swingTargetUsd, baseCurrency)} (${swingTargetPct}% swing pool)`}
            >
              <div className="flex items-center justify-between text-[10px] tabular-nums">
                <span className="text-[#8E8E93]">Peak Pool</span>
                <span
                  className={`font-semibold ${
                    monthData.summary.peakPoolPct > 100
                      ? 'text-[#FF453A]'
                      : monthData.summary.peakPoolPct >= 80
                      ? 'text-[#E5B84B]'
                      : 'text-[#D4D4D8]'
                  }`}
                >
                  {monthData.summary.peakPoolPct}%
                </span>
              </div>
              <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className={`h-full rounded-full transition-all ${
                    monthData.summary.peakPoolPct > 100
                      ? 'bg-[#FF453A]'
                      : monthData.summary.peakPoolPct >= 80
                      ? 'bg-[#E5B84B]'
                      : 'bg-white/60'
                  }`}
                  style={{
                    width: `${Math.min(100, monthData.summary.peakPoolPct)}%`,
                  }}
                />
              </div>
              <div className="mt-0.5 truncate text-[10px] text-[#636366] tabular-nums">
                {formatMoney(monthData.summary.peakDeployedUsd, baseCurrency)}
              </div>
            </div>
          </div>

          {/* Zone 2: Frosted 2-Tab Segmented Switcher */}
          <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
            {(
              [
                { id: 'trades', label: 'Trades' },
                { id: 'insights', label: 'Insights' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSidebarTab(tab.id)}
                className={`rounded-md py-1 text-[11px] font-medium transition-all ${
                  sidebarTab === tab.id
                    ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                    : 'text-[#8E8E93] hover:text-[#F5F5F7]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {sidebarTab === 'trades' ? (
            <div className="space-y-3">
              {/* Active Swings */}
              {monthData.summary.activeTradesInMonth.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[#636366]">
                    <span>Active Swings</span>
                    <span className="tabular-nums">
                      {monthData.summary.activeTradesInMonth.length}
                    </span>
                  </div>
                  <div className="max-h-[132px] space-y-1 overflow-y-auto pr-0.5">
                    {monthData.summary.activeTradesInMonth.map((at) => {
                      const unreal = calcUnrealizedPnl(at);
                      const days = calcDaysHeld(at.entry_date);
                      const hasWarn =
                        at.ema10_under_2days ||
                        at.ema21_failed_close ||
                        at.ema50_hit_magnet ||
                        (at.stop_loss_price > 0 && at.current_price <= at.stop_loss_price);

                      return (
                        <button
                          key={at.id}
                          type="button"
                          onClick={() => setSelectedTradeId(at.id)}
                          onMouseEnter={() => setHoveredTradeId(at.id)}
                          onMouseLeave={() => setHoveredTradeId(null)}
                          className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-[11px] tabular-nums transition-colors hover:bg-white/[0.07] ${
                            selectedTradeId === at.id || hoveredTradeId === at.id
                              ? 'bg-white/[0.08]'
                              : 'bg-white/[0.025]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-semibold text-[#F5F5F7]">
                              {at.ticker}
                            </span>
                            {at.is_demo && (
                              <span className="rounded border border-white/15 bg-white/[0.04] px-1 text-[8px] font-medium uppercase text-[#8E8E93]">
                                Demo
                              </span>
                            )}
                            {hasWarn && (
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#FF453A]"
                                title="EMA reversal or stop triggered"
                              />
                            )}
                            {at.dd_score < 6 && (
                              <span
                                className="rounded bg-[#E5B84B]/15 px-1 text-[9px] font-medium text-[#E5B84B]"
                                title="DD < 6 Momentum play"
                              >
                                M
                              </span>
                            )}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={`font-medium ${
                                unreal.pct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                              }`}
                            >
                              {formatPct(unreal.pct, true)}
                            </span>
                            <span className="text-[10px] text-[#636366]">{days}d</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Closed Exits */}
              {monthData.summary.closedTrades.length > 0 && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[#636366]">
                    <span>Closed Exits</span>
                    <span className="tabular-nums">
                      {monthData.summary.closedTrades.length}
                    </span>
                  </div>
                  <div className="max-h-[156px] space-y-1 overflow-y-auto pr-0.5">
                    {monthData.summary.closedTrades.map((ct) => (
                      <button
                        key={ct.id}
                        type="button"
                        onClick={() => setSelectedTradeId(ct.id)}
                        onMouseEnter={() => setHoveredTradeId(ct.id)}
                        onMouseLeave={() => setHoveredTradeId(null)}
                        className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-[11px] tabular-nums transition-colors hover:bg-white/[0.07] ${
                          selectedTradeId === ct.id || hoveredTradeId === ct.id
                            ? 'bg-white/[0.08]'
                            : 'bg-white/[0.025]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-semibold text-[#F5F5F7]">
                            {ct.ticker}
                          </span>
                          {ct.is_demo && (
                            <span className="rounded border border-white/15 bg-white/[0.04] px-1 text-[8px] font-medium uppercase text-[#8E8E93]">
                              Demo
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span
                            className={`font-medium ${
                              ct.realized_pnl_usd >= 0
                                ? 'text-[#30D158]'
                                : 'text-[#FF453A]'
                            } ${getBlurClass(blurPnl, 'sm')}`}
                          >
                            {formatMoney(ct.realized_pnl_usd, ct.currency || baseCurrency, true)}
                          </span>
                          <span className="text-[10px] text-[#636366]">
                            {ct.r_multiple >= 0
                              ? `+${ct.r_multiple.toFixed(1)}R`
                              : `${ct.r_multiple.toFixed(1)}R`}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {monthData.summary.activeTradesInMonth.length === 0 &&
                monthData.summary.closedTrades.length === 0 && (
                  <div className="rounded-lg border border-white/[0.05] bg-white/[0.015] px-3 py-2.5 text-center text-[11px] text-[#636366]">
                    {showExamples || showPaperTrades
                      ? `No trades in ${monthData.monthLabel.split(' ')[0]}`
                      : `No real trades in ${monthData.monthLabel.split(' ')[0]}`}
                  </div>
                )}

              {/* Monthly Review Rule & Shortcut */}
              {(monthRule || onOpenMonthlyReview) && (
                <div className="rounded-lg border border-[#C8A86B]/25 bg-[#C8A86B]/[0.05] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#E5B84B]">
                      <Compass className="h-3 w-3" />
                      Carry-Forward Rule
                    </span>
                    {onOpenMonthlyReview && (
                      <button
                        type="button"
                        onClick={() => onOpenMonthlyReview(monthData.monthKey)}
                        className="inline-flex items-center gap-1 rounded border border-white/12 bg-white/[0.05] px-2 py-0.5 text-[10px] font-medium text-[#F5F5F7] transition-colors hover:bg-white/[0.12]"
                      >
                        <ClipboardCheck className="h-2.5 w-2.5" />
                        Review
                      </button>
                    )}
                  </div>
                  {monthRule ? (
                    <p className="mt-1 text-[11px] leading-snug text-[#F5F5F7]">“{monthRule}”</p>
                  ) : (
                    <p className="mt-1 text-[10px] text-[#8E8E93]">
                      No rule saved for {monthData.monthLabel.split(' ')[0]} yet.
                    </p>
                  )}
                </div>
              )}

              {/* Monthly Reflection Note */}
              <div>
                <div className="mb-1 flex items-center justify-between text-[10px]">
                  <span className="font-medium uppercase tracking-wider text-[#636366]">
                    Monthly Note
                  </span>
                  {isCurrentPanel && noteStatus === 'saving' && (
                    <span className="text-[#8E8E93]">Saving...</span>
                  )}
                  {isCurrentPanel && noteStatus === 'saved' && (
                    <span className="text-[#30D158]">Saved</span>
                  )}
                  {isCurrentPanel && noteStatus === 'local' && (
                    <span className="text-[#E5B84B]" title="Saved locally in browser">
                      Local only
                    </span>
                  )}
                </div>
                <textarea
                  aria-label={`Monthly reflection notes for ${monthData.monthLabel}`}
                  rows={isCurrentPanel && noteFocused ? 4 : 2}
                  readOnly={!isCurrentPanel}
                  tabIndex={isCurrentPanel ? 0 : -1}
                  value={noteDraft}
                  onChange={(e) => {
                    if (isCurrentPanel) setNoteDraft(e.target.value);
                  }}
                  onFocus={() => {
                    if (isCurrentPanel) setNoteFocused(true);
                  }}
                  onBlur={() => {
                    if (!isCurrentPanel) return;
                    setNoteFocused(false);
                    void onPersistNote(monthData.monthKey, noteDraft);
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="Notes on market regime or lessons..."
                  className="glass-input w-full resize-none rounded-lg px-2.5 py-2 text-[11px] leading-relaxed"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* Activity & Best/Worst */}
              <div className="glass-subcard space-y-1.5 rounded-lg p-2.5 text-[11px] tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-[#8E8E93]">Opened / Closed</span>
                  <span className="font-medium text-[#F5F5F7]">
                    {monthData.summary.openedCount} / {monthData.summary.closedCount}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#8E8E93]">Avg Held</span>
                  <span className="font-medium text-[#F5F5F7]">
                    {monthData.summary.closedCount > 0
                      ? `${monthData.summary.avgDaysHeld}d`
                      : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#8E8E93]">Peak Active</span>
                  <span className="font-medium text-[#F5F5F7]">
                    {monthData.summary.peakConcurrentInMonth}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#8E8E93]">Avg R</span>
                  <span
                    className={`font-medium ${
                      monthData.summary.closedCount === 0
                        ? 'text-[#F5F5F7]'
                        : monthData.summary.avgR >= 0
                        ? 'text-[#30D158]'
                        : 'text-[#FF453A]'
                    }`}
                  >
                    {monthData.summary.closedCount > 0
                      ? `${monthData.summary.avgR >= 0 ? '+' : ''}${monthData.summary.avgR.toFixed(2)}R`
                      : '—'}
                  </span>
                </div>

                {monthData.summary.bestTrade && (
                  <button
                    type="button"
                    onClick={() => setSelectedTradeId(monthData.summary.bestTrade!.id)}
                    onMouseEnter={() => setHoveredTradeId(monthData.summary.bestTrade!.id)}
                    onMouseLeave={() => setHoveredTradeId(null)}
                    className="flex w-full items-center justify-between border-t border-white/[0.06] pt-1.5 text-left transition-colors hover:text-white"
                  >
                    <span className="text-[#8E8E93]">
                      Best ·{' '}
                      <strong className="font-semibold text-[#F5F5F7]">
                        {monthData.summary.bestTrade.ticker}
                      </strong>
                    </span>
                    <span
                      className={`font-medium ${
                        monthData.summary.bestTrade.realized_pnl_usd >= 0
                          ? 'text-[#30D158]'
                          : 'text-[#FF453A]'
                      } ${getBlurClass(blurPnl, 'sm')}`}
                    >
                      {formatMoney(
                        monthData.summary.bestTrade.realized_pnl_usd,
                        monthData.summary.bestTrade.currency || baseCurrency,
                        true
                      )}
                    </span>
                  </button>
                )}

                {monthData.summary.worstTrade && (
                  <button
                    type="button"
                    onClick={() => setSelectedTradeId(monthData.summary.worstTrade!.id)}
                    onMouseEnter={() => setHoveredTradeId(monthData.summary.worstTrade!.id)}
                    onMouseLeave={() => setHoveredTradeId(null)}
                    className="flex w-full items-center justify-between text-left transition-colors hover:text-white"
                  >
                    <span className="text-[#8E8E93]">
                      Worst ·{' '}
                      <strong className="font-semibold text-[#F5F5F7]">
                        {monthData.summary.worstTrade.ticker}
                      </strong>
                    </span>
                    <span
                      className={`font-medium ${
                        monthData.summary.worstTrade.realized_pnl_usd >= 0
                          ? 'text-[#30D158]'
                          : 'text-[#FF453A]'
                      } ${getBlurClass(blurPnl, 'sm')}`}
                    >
                      {formatMoney(
                        monthData.summary.worstTrade.realized_pnl_usd,
                        monthData.summary.worstTrade.currency || baseCurrency,
                        true
                      )}
                    </span>
                  </button>
                )}
              </div>

              {/* Discipline & Patience */}
              <div className="glass-subcard space-y-1.5 rounded-lg p-2.5 text-[11px] tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-[#8E8E93]">Setup Adherence</span>
                  <span className="font-medium text-[#F5F5F7]">
                    {monthData.summary.discipline.adherencePct !== null
                      ? `${monthData.summary.discipline.adherencePct}%`
                      : '—'}
                  </span>
                </div>
                {monthData.summary.discipline.adherencePct !== null && (
                  <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className={`h-full rounded-full ${
                        monthData.summary.discipline.adherencePct >= 80
                          ? 'bg-[#30D158]'
                          : monthData.summary.discipline.adherencePct >= 60
                          ? 'bg-[#E5B84B]'
                          : 'bg-[#FF453A]'
                      }`}
                      style={{
                        width: `${monthData.summary.discipline.adherencePct}%`,
                      }}
                    />
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-[#8E8E93]">DD Mix</span>
                  <span className="font-medium text-[#D4D4D8]">
                    {monthData.summary.discipline.holdableCount} Hold ·{' '}
                    {monthData.summary.discipline.momentumCount} Mom
                  </span>
                </div>
                {monthData.summary.discipline.topExitReason && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-[#8E8E93]">Top Exit</span>
                    <span className="truncate font-medium text-[#F5F5F7]">
                      {monthData.summary.discipline.topExitReason.reason} (
                      {monthData.summary.discipline.topExitReason.count})
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-[#8E8E93]">Patience</span>
                  <span className="font-medium text-[#D4D4D8]">
                    {monthData.summary.discipline.soldEarlyCount} early ·{' '}
                    {monthData.summary.discipline.reversedAfterCount} rev
                  </span>
                </div>
              </div>

              {/* Sector Exposure */}
              <div className="glass-subcard space-y-1.5 rounded-lg p-2.5 text-[11px]">
                <div className="text-[10px] font-medium uppercase tracking-wider text-[#636366]">
                  Sector Exposure
                </div>
                {monthData.summary.sectorBreakdown.length === 0 ? (
                  <div className="text-[#636366]">No sector exposure</div>
                ) : (
                  <div className="space-y-1.5">
                    {monthData.summary.sectorBreakdown.slice(0, 4).map((sec) => {
                      const dotColor = sectorColorMap.get(sec.sector) ?? '#A1A1AA';
                      return (
                        <div key={sec.sector} className="space-y-0.5 tabular-nums">
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: dotColor }}
                              />
                              <span className="truncate text-[#D4D4D8]">{sec.sector}</span>
                            </span>
                            <span className="shrink-0 text-[#8E8E93]">
                              {sec.count} ({sec.pct}%)
                            </span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.05]">
                            <div
                              className="h-full rounded-full opacity-75"
                              style={{
                                width: `${sec.pct}%`,
                                backgroundColor: dotColor,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Zone 3: Always-Visible 6-Month Clickable P&L Mini Bar Strip */}
        <div className="border-t border-white/[0.08] pt-3">
          <div className="mb-2 flex items-center justify-between text-[10px] uppercase tracking-wider text-[#636366]">
            <span>6-Month P&amp;L</span>
            <span>Click to jump</span>
          </div>
          {(() => {
            const maxAbsPnl = Math.max(
              1,
              ...recentMonths.map((rm) => Math.abs(rm.realizedPnlUsd))
            );
            return (
              <div className="grid grid-cols-6 gap-1">
                {recentMonths.map((rm) => {
                  const isCurrent = rm.monthKey === monthData.monthKey;
                  const hasClosed = rm.closedCount > 0;
                  const isPos = rm.realizedPnlUsd >= 0;
                  const barPct = hasClosed
                    ? Math.max(16, Math.round((Math.abs(rm.realizedPnlUsd) / maxAbsPnl) * 100))
                    : 0;

                  return (
                    <button
                      key={rm.monthKey}
                      type="button"
                      onClick={() => onNavigateMonth(rm.year, rm.monthIndex0)}
                      onMouseEnter={(e) =>
                        setHoverTooltip({
                          kind: 'month',
                          x: e.clientX,
                          y: e.clientY,
                          month: rm,
                        })
                      }
                      onMouseMove={(e) =>
                        setHoverTooltip({
                          kind: 'month',
                          x: e.clientX,
                          y: e.clientY,
                          month: rm,
                        })
                      }
                      onMouseLeave={() => setHoverTooltip(null)}
                      className={`group flex flex-col items-center rounded-md px-0.5 py-1 transition-colors hover:bg-white/[0.07] ${
                        isCurrent ? 'bg-white/[0.08] ring-1 ring-white/[0.14]' : ''
                      }`}
                    >
                      {/* Upper positive half */}
                      <div className="flex h-6 w-full items-end justify-center">
                        {hasClosed && isPos && (
                          <div
                            className="w-2.5 rounded-t-[2px] bg-[#30D158]/85 transition-all group-hover:bg-[#30D158]"
                            style={{ height: `${barPct}%` }}
                          />
                        )}
                        {!hasClosed && (
                          <div className="h-[2px] w-2 rounded-full bg-white/15" />
                        )}
                      </div>

                      {/* Zero baseline */}
                      <div className="h-px w-full bg-white/[0.12]" />

                      {/* Lower negative half */}
                      <div className="flex h-6 w-full items-start justify-center">
                        {hasClosed && !isPos && (
                          <div
                            className="w-2.5 rounded-b-[2px] bg-[#FF453A]/85 transition-all group-hover:bg-[#FF453A]"
                            style={{ height: `${barPct}%` }}
                          />
                        )}
                      </div>

                      <span
                        className={`mt-1 text-[9px] font-medium tabular-nums ${
                          isCurrent ? 'text-[#F5F5F7]' : 'text-[#636366] group-hover:text-[#A1A1AA]'
                        }`}
                      >
                        {rm.shortLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })()}
        </div>
      </aside>
    </div>
  );
});

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="inline-block h-2 w-2 rounded-full"
        style={{ backgroundColor: color }}
      />
      <span className="text-[#A1A1AA]">{label}</span>
    </span>
  );
}

function TradeSpanPill({
  segment,
  colCount,
  colorMode,
  sectorColorMap,
  isHovered,
  isDimmed,
  isSelected,
  onHover,
  onSelect,
  onTooltipChange,
}: {
  segment: WeekBarSegment;
  colCount: number;
  colorMode: CalendarColorMode;
  sectorColorMap: Map<string, string>;
  isHovered: boolean;
  isDimmed: boolean;
  isSelected: boolean;
  onHover: (id: number | null) => void;
  onSelect: (id: number) => void;
  onTooltipChange: (next: CalendarTooltipState | null) => void;
}) {
  const { trade, lane, startCol, spanCols, startsInWeek, endsInWeek, isOngoingEnd, daysHeld, returnPct, executionsInWeek } =
    segment;

  const theme = getTradePillTheme(trade, colorMode, sectorColorMap);
  const leftPct = (startCol / colCount) * 100;
  const widthPct = (spanCols / colCount) * 100;

  const hasWarning =
    trade.status !== 'CLOSED' &&
    (trade.ema10_under_2days ||
      trade.ema21_failed_close ||
      trade.ema50_hit_magnet ||
      (trade.stop_loss_price > 0 && trade.current_price <= trade.stop_loss_price));

  return (
    <div
      style={{
        left: `${leftPct}%`,
        width: `${widthPct}%`,
        top: `${lane * LANE_HEIGHT_PX}px`,
        height: `${BAR_HEIGHT_PX}px`,
      }}
      className={`pointer-events-auto absolute ${startsInWeek ? 'pl-1' : 'pl-0'} ${
        endsInWeek ? 'pr-1' : 'pr-0'
      } ${isHovered || isSelected ? 'z-20' : 'z-10'}`}
    >
      <button
        type="button"
        onClick={() => onSelect(trade.id)}
        onMouseEnter={(e) => {
          onHover(trade.id);
          onTooltipChange({ kind: 'trade', x: e.clientX, y: e.clientY, segment });
        }}
        onMouseMove={(e) => {
          onTooltipChange({ kind: 'trade', x: e.clientX, y: e.clientY, segment });
        }}
        onMouseLeave={() => {
          onHover(null);
          onTooltipChange(null);
        }}
        style={{
          backgroundColor: theme.bgStyle,
          borderColor: theme.borderStyle,
          borderLeftColor: startsInWeek ? theme.accentHex : theme.borderStyle,
        }}
        className={`relative flex h-full w-full items-center justify-between gap-1 overflow-visible border text-left text-[11px] backdrop-blur-md transition-all ${
          startsInWeek ? 'rounded-l-md border-l-[3px]' : 'rounded-l-none border-l-0'
        } ${endsInWeek ? 'rounded-r-md' : 'rounded-r-none border-r-0'} ${
          trade.is_demo ? 'border-dashed' : ''
        } ${isSelected ? 'ring-1 ring-white/75' : isHovered ? 'ring-1 ring-white/45 brightness-110' : ''} ${
          isDimmed ? 'opacity-45' : 'opacity-100'
        }`}
      >
        {/* Left Label */}
        <span className="flex min-w-0 items-center gap-1 overflow-hidden px-1.5">
          {!startsInWeek && <span className="shrink-0 text-[10px] text-[#8E8E93]">‹</span>}
          <span className="truncate font-semibold tracking-tight text-[#F5F5F7]">
            {trade.ticker}
          </span>
          {hasWarning && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#FF453A]" />}
          {trade.status === 'PARTIAL' && spanCols >= 2 && (
            <span className="shrink-0 rounded bg-[#E5B84B]/20 px-1 text-[9px] font-medium text-[#E5B84B]">
              {trade.shares > 0
                ? `${Math.max(1, Math.min(99, Math.round((trade.remaining_shares / trade.shares) * 100)))}%`
                : 'Part'}
            </span>
          )}
        </span>

        {/* Right Performance + Days */}
        <span className="flex shrink-0 items-center gap-1 pr-1.5 tabular-nums">
          <span className={`font-medium ${theme.pnlClass}`}>{formatPct(returnPct, true)}</span>
          {spanCols >= 2 && (
            <span className="text-[10px] text-[#A1A1AA]">· {daysHeld}d</span>
          )}
          {isOngoingEnd && (
            <span className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-[#64D2FF] shadow-[0_0_6px_#64D2FF]" />
          )}
        </span>

        {/* Execution Pins (Partial Exits / EMA Buybacks) */}
        {executionsInWeek.map((pin) => {
          const sameColPins = executionsInWeek.filter((p) => p.colIndex === pin.colIndex);
          const idxInCol = sameColPins.findIndex((p) => p.execution.id === pin.execution.id);
          const colOffset = sameColPins.length > 1 ? (idxInCol - (sameColPins.length - 1) / 2) * 0.22 : 0;
          const pinLeftPct = ((pin.colIndex - startCol + 0.5 + colOffset) / spanCols) * 100;
          const isPartial = pin.execution.execution_type === 'PARTIAL_EXIT';

          return (
            <span
              key={pin.execution.id}
              style={{ left: `${pinLeftPct}%` }}
              onMouseEnter={(e) => {
                e.stopPropagation();
                onTooltipChange({
                  kind: 'execution',
                  x: e.clientX,
                  y: e.clientY,
                  ticker: trade.ticker,
                  currency: trade.currency || 'USD',
                  pin,
                });
              }}
              onMouseMove={(e) => {
                e.stopPropagation();
                onTooltipChange({
                  kind: 'execution',
                  x: e.clientX,
                  y: e.clientY,
                  ticker: trade.ticker,
                  currency: trade.currency || 'USD',
                  pin,
                });
              }}
              onMouseLeave={(e) => {
                e.stopPropagation();
                onTooltipChange({ kind: 'trade', x: e.clientX, y: e.clientY, segment });
              }}
              className={`pointer-events-auto absolute -bottom-[4px] z-30 h-2 w-2 -translate-x-1/2 rotate-45 border border-[#0a0a0c] ${
                isPartial ? 'bg-[#E5B84B]' : 'bg-[#64D2FF]'
              }`}
            />
          );
        })}
      </button>
    </div>
  );
}

function CalendarHoverTooltipCard({
  tooltip,
  baseCurrency,
}: {
  tooltip: CalendarTooltipState;
  baseCurrency: string;
}) {
  const { blurPnl } = usePrivacy();
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;

  const estW = 276;
  const estH = 196;
  const rawLeft = tooltip.x + estW + 16 > vw ? tooltip.x - estW - 8 : tooltip.x + 14;
  const rawTop = tooltip.y + estH + 16 > vh ? tooltip.y - estH - 8 : tooltip.y + 14;
  const left = Math.max(12, Math.min(vw - estW - 12, rawLeft));
  const top = Math.max(12, Math.min(vh - estH - 12, rawTop));

  const cardStyle = {
    left: `${left}px`,
    top: `${top}px`,
    backgroundColor: 'var(--tooltip-bg)',
    border: '1px solid var(--tooltip-border)',
    borderRadius: '10px',
    boxShadow: 'var(--tooltip-shadow)',
    backdropFilter: 'blur(20px)',
    WebkitBackdropFilter: 'blur(20px)',
  };

  if (tooltip.kind === 'trade') {
    const { trade, daysHeld, returnPct, pnlUsd } = tooltip.segment;
    const isPositive = pnlUsd >= 0;
    const retPositive = returnPct >= 0;

    return (
      <div
        style={cardStyle}
        className="pointer-events-none fixed z-50 min-w-[224px] max-w-[270px] px-3.5 py-2.5 text-xs text-[#F5F5F7]"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 truncate">
            <span className="font-semibold text-[#F5F5F7]">{trade.ticker}</span>
            {trade.company_name && (
              <span className="ml-1.5 text-[11px] text-[#8E8E93]">{trade.company_name}</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {trade.is_demo && (
              <span className="rounded border border-dashed border-white/20 px-1.5 py-0.5 text-[10px] text-[#A1A1AA]">
                Example
              </span>
            )}
            <span className="rounded border border-white/[0.08] bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-[#D4D4D8]">
              {trade.status}
            </span>
          </div>
        </div>

        <div className="mt-1.5 space-y-0.5 tabular-nums">
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">Dates:</span>
            <span className="text-[#D4D4D8]">
              {formatDateEu(trade.entry_date)} → {trade.exit_date ? formatDateEu(trade.exit_date) : 'Open'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">Days Held:</span>
            <span className="text-[#F5F5F7]">{daysHeld}d</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">Return:</span>
            <span className={`font-semibold ${retPositive ? 'text-[#30D158]' : 'text-[#FF453A]'}`}>
              {formatPct(returnPct, true)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">
              {trade.status === 'CLOSED' ? 'Realized P&L:' : 'Projected P&L:'}
            </span>
            <span
              className={`font-semibold ${isPositive ? 'text-[#30D158]' : 'text-[#FF453A]'} ${getBlurClass(blurPnl, 'sm')}`}
            >
              {formatMoney(pnlUsd, trade.currency || baseCurrency, true)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] pt-1 text-[11px]">
            <span className="text-[#8E8E93]">Setup:</span>
            <span className="truncate text-[#A1A1AA]">
              {trade.sector} · {ENTRY_LINE_LABELS[trade.entry_line_type].short}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (tooltip.kind === 'execution') {
    const { ticker, currency, pin } = tooltip;
    const execCur = currency || baseCurrency;
    const isPartial = pin.execution.execution_type === 'PARTIAL_EXIT';

    return (
      <div
        style={cardStyle}
        className="pointer-events-none fixed z-50 min-w-[210px] max-w-[260px] px-3.5 py-2.5 text-xs text-[#F5F5F7]"
      >
        <div className="flex items-center gap-2 font-semibold text-[#F5F5F7]">
          <span
            className={`inline-block h-2 w-2 rotate-45 ${
              isPartial ? 'bg-[#E5B84B]' : 'bg-[#64D2FF]'
            }`}
          />
          <span>
            {ticker} · {isPartial ? 'Partial Exit' : 'EMA Buyback'}
          </span>
        </div>

        <div className="mt-1.5 space-y-0.5 tabular-nums">
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">Date:</span>
            <span className="text-[#F5F5F7]">{formatDateEu(pin.isoDate)}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">Price:</span>
            <span className="text-[#F5F5F7]">{formatPrice(pin.execution.price, execCur)}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-[#8E8E93]">Shares:</span>
            <span className="text-[#F5F5F7]">{pin.execution.shares.toFixed(1)} sh</span>
          </div>
          {pin.execution.realized_pnl_usd !== 0 && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-[#8E8E93]">Realized P&amp;L:</span>
              <span
                className={`font-semibold ${
                  pin.execution.realized_pnl_usd >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                } ${getBlurClass(blurPnl, 'sm')}`}
              >
                {formatMoney(pin.execution.realized_pnl_usd, execCur, true)}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }

  const { month } = tooltip;
  const hasClosed = month.closedCount > 0;

  return (
    <div
      style={cardStyle}
      className="pointer-events-none fixed z-50 min-w-[200px] max-w-[250px] px-3.5 py-2.5 text-xs text-[#F5F5F7]"
    >
      <div className="font-semibold text-[#F5F5F7]">{month.fullLabel}</div>
      <div className="mt-1 space-y-0.5 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Closed P&amp;L:</span>
          <span
            className={`font-semibold ${
              !hasClosed
                ? 'text-[#636366]'
                : month.realizedPnlUsd >= 0
                ? 'text-[#30D158]'
                : 'text-[#FF453A]'
            }`}
          >
            {hasClosed ? (
              <span className={getBlurClass(blurPnl, 'sm')}>
                {formatMoney(month.realizedPnlUsd, baseCurrency, true)}
              </span>
            ) : (
              '—'
            )}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Closed Trades:</span>
          <span className="text-[#F5F5F7]">{month.closedCount}</span>
        </div>
      </div>
    </div>
  );
}

function TradeInspectorDrawer({
  trade,
  baseCurrency,
  onClose,
  onEdit,
  onPartialExit,
  onBuyback,
  onCloseTrade,
  onPreviewChart,
}: {
  trade: Trade;
  baseCurrency: string;
  onClose: () => void;
  onEdit: () => void;
  onPartialExit: () => void;
  onBuyback: () => void;
  onCloseTrade: () => void;
  onPreviewChart: (path: string) => void;
}) {
  const { blurPnl } = usePrivacy();
  const tradeCur = trade.currency || baseCurrency;
  const isCrossCurrency = tradeCur !== baseCurrency;
  const isActive = trade.status !== 'CLOSED';
  const daysHeld = calcDaysHeld(trade.entry_date, trade.exit_date);
  const windowPct = Math.min(100, Math.round((daysHeld / 45) * 100));
  const unreal = calcUnrealizedPnl(trade);
  const displayPnl = isActive ? unreal.totalProjectedUsd : trade.realized_pnl_usd;
  const displayPct = isActive
    ? trade.status === 'PARTIAL' && trade.position_size_usd > 0
      ? Number(((unreal.totalProjectedUsd / trade.position_size_usd) * 100).toFixed(2))
      : unreal.pct
    : trade.realized_pnl_pct;

  const displayR = calcLiveR(trade);

  const hasEmaTrigger =
    isActive && (trade.ema10_under_2days || trade.ema21_failed_close || trade.ema50_hit_magnet);
  const hitStop = isActive && trade.stop_loss_price > 0 && trade.current_price <= trade.stop_loss_price;
  const lineMeta = ENTRY_LINE_LABELS[trade.entry_line_type];

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-[var(--titlebar-height,0px)] z-[35] flex justify-end bg-black/55 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Trade details for ${trade.ticker}`}
    >
      <aside
        className="glass-modal flex h-full w-full max-w-[440px] flex-col justify-between overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-semibold tracking-tight text-[#F5F5F7]">
                {trade.ticker}
              </h3>
              <span
                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                  trade.status === 'CLOSED'
                    ? trade.realized_pnl_usd >= 0
                      ? 'border-[#30D158]/30 bg-[#30D158]/10 text-[#30D158]'
                      : 'border-[#FF453A]/30 bg-[#FF453A]/10 text-[#FF6961]'
                    : trade.status === 'PARTIAL'
                    ? 'border-[#E5B84B]/30 bg-[#E5B84B]/10 text-[#E5B84B]'
                    : 'border-[#64D2FF]/30 bg-[#64D2FF]/10 text-[#64D2FF]'
                }`}
              >
                {trade.status}
              </span>
              {trade.is_demo && (
                <span className="rounded-md border border-dashed border-white/20 bg-white/[0.05] px-2 py-0.5 text-[11px] text-[#D4D4D8]">
                  Example
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[#8E8E93]">
              {trade.company_name || trade.ticker} · {trade.sector}
              {trade.correlation_group ? ` (${trade.correlation_group})` : ''}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/[0.08] hover:text-[#F5F5F7]"
            title="Close Inspector (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Active Alerts */}
          {hasEmaTrigger && (
            <div className="flex items-center gap-2 rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3 py-2 text-xs text-[#FF6961]">
              <Flame className="h-4 w-4 shrink-0 text-[#FF453A]" />
              <span>Reversal warning sign triggered — strategy calls for selling position.</span>
            </div>
          )}
          {hitStop && (
            <div className="flex items-center gap-2 rounded-lg border border-[#E5B84B]/35 bg-[#E5B84B]/10 px-3 py-2 text-xs text-[#E5B84B]">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>
                Price ({formatPrice(trade.current_price, tradeCur)}) is at/below hard stop (
                {formatPrice(trade.stop_loss_price, tradeCur)}).
              </span>
            </div>
          )}

          {/* Key Metrics Grid */}
          <div className="grid grid-cols-2 gap-2.5 text-xs tabular-nums">
            <div className="glass-subcard rounded-lg p-3">
              <div className="text-[11px] text-[#8E8E93]">
                {isActive ? 'Projected P&L' : 'Realized P&L'}
              </div>
              <div
                className={`mt-0.5 text-base font-semibold ${
                  displayPnl >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                }`}
              >
                <span className={getBlurClass(blurPnl, 'md')}>{formatMoney(displayPnl, tradeCur, true)}</span>
              </div>
              <div
                className={`text-[11px] ${
                  displayPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                }`}
              >
                {formatPct(displayPct, true)} ·{' '}
                {displayR >= 0 ? `+${displayR.toFixed(2)}R` : `${displayR.toFixed(2)}R`}
              </div>
            </div>

            <div className="glass-subcard rounded-lg p-3">
              <div className="text-[11px] text-[#8E8E93]">
                Entry → {isActive ? 'Current' : 'Exit'}
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[#F5F5F7]">
                {formatPrice(trade.entry_price, tradeCur)} →{' '}
                {formatPrice(isActive ? trade.current_price : trade.exit_price ?? trade.current_price, tradeCur)}
              </div>
              <div className="text-[11px] text-[#8E8E93]">
                {formatMoney(trade.position_size_usd, tradeCur, false, 0)}
                {isCrossCurrency
                  ? ` (≈ ${formatMoney(toBaseAmount(trade.position_size_usd, trade.fx_rate_to_base), baseCurrency, false, 0)})`
                  : ''}{' '}
                · Beta {trade.beta_1y.toFixed(2)}
              </div>
            </div>
          </div>

          {/* Holding Window Bar */}
          <div className="glass-subcard rounded-lg px-3.5 py-2.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1.5 text-[#A1A1AA]">
                <Clock className="h-3.5 w-3.5 text-[#8E8E93]" />
                {formatDateEu(trade.entry_date)} → {trade.exit_date ? formatDateEu(trade.exit_date) : 'Today'} ·{' '}
                <strong className="font-medium text-[#F5F5F7] tabular-nums">{daysHeld}d</strong>
              </span>
              <span
                className={`font-medium ${
                  daysHeld > 45
                    ? 'text-[#FF453A]'
                    : daysHeld >= 35
                    ? 'text-[#E5B84B]'
                    : 'text-[#8E8E93]'
                }`}
              >
                {daysHeld > 45 ? 'Past 6w Cap' : daysHeld < 3 ? '< 3d Min' : '3d–6w Window'}
              </span>
            </div>
            <div className="relative mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="absolute bottom-0 top-0 left-[6.6%] z-10 w-px bg-white/30"
                title="3-Day Min"
              />
              <div
                className={`h-full rounded-full ${
                  daysHeld > 45
                    ? 'bg-[#FF453A]'
                    : daysHeld >= 35
                    ? 'bg-[#E5B84B]'
                    : 'bg-white/75'
                }`}
                style={{ width: `${windowPct}%` }}
              />
            </div>
          </div>

          {/* Strategy Snapshot */}
          <div className="glass-subcard space-y-2 rounded-lg p-3.5 text-xs">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
              Strategy Snapshot
            </div>
            <div className="grid grid-cols-2 gap-y-2 text-[11px]">
              <div>
                <span className="text-[#8E8E93]">Entry Line:</span>{' '}
                <span className="font-medium text-[#F5F5F7]">{lineMeta.short}</span>
              </div>
              <div>
                <span className="text-[#8E8E93]">Timeframe:</span>{' '}
                <span className="font-medium text-[#F5F5F7]">{trade.timeframe}</span>
              </div>
              <div>
                <span className="text-[#8E8E93]">RSI(14):</span>{' '}
                <span className="font-medium text-[#F5F5F7] tabular-nums">{trade.rsi_14}</span>
              </div>
              <div>
                <span className="text-[#8E8E93]">DD Score:</span>{' '}
                <span
                  className={`font-medium tabular-nums ${
                    trade.dd_score >= 6 ? 'text-[#30D158]' : 'text-[#E5B84B]'
                  }`}
                >
                  {trade.dd_score}/10 ({trade.dd_score >= 6 ? 'Holdable' : 'Momentum'})
                </span>
              </div>
              {trade.exit_reason && (
                <div className="col-span-2">
                  <span className="text-[#8E8E93]">Exit Reason:</span>{' '}
                  <span className="font-medium text-[#F5F5F7]">{trade.exit_reason}</span>
                </div>
              )}
            </div>
            {trade.dd_score < 6 && isActive && (
              <div className="rounded-md border border-[#E5B84B]/25 bg-[#E5B84B]/[0.07] px-2.5 py-1.5 text-[11px] text-[#E5B84B]">
                Momentum play (DD &lt; 6) — do not hold long-term; exit fast on EMA warning signs.
              </div>
            )}
          </div>

          {/* Execution Timeline */}
          <div className="glass-subcard space-y-2 rounded-lg p-3.5 text-xs">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
              Execution Timeline
            </div>
            <div className="space-y-1.5 text-[11px] tabular-nums">
              <div className="flex items-center justify-between text-[#D4D4D8]">
                <span className="flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#30D158]" />
                  {formatDateEu(trade.entry_date)} · Entry ({trade.shares.toFixed(1)} sh)
                </span>
                <span className="font-medium text-[#F5F5F7]">{formatPrice(trade.entry_price, tradeCur)}</span>
              </div>

              {trade.executions.map((ex) => {
                const isPartial = ex.execution_type === 'PARTIAL_EXIT';
                return (
                  <div key={ex.id} className="flex items-center justify-between text-[#D4D4D8]">
                    <span className="flex items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 rotate-45 ${
                          isPartial ? 'bg-[#E5B84B]' : 'bg-[#64D2FF]'
                        }`}
                      />
                      {formatDateEu(ex.execution_date)} · {isPartial ? 'Partial Exit' : 'EMA Buyback'} (
                      {ex.shares.toFixed(1)} sh)
                    </span>
                    <span className="font-medium text-[#F5F5F7]">
                      {formatPrice(ex.price, tradeCur)}
                      {ex.realized_pnl_usd !== 0 && (
                        <span
                          className={`ml-1.5 ${
                            ex.realized_pnl_usd >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                          } ${getBlurClass(blurPnl, 'sm')}`}
                        >
                          {formatMoney(ex.realized_pnl_usd, tradeCur, true)}
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}

              {trade.status === 'CLOSED' && trade.exit_date && (
                <div className="flex items-center justify-between text-[#D4D4D8]">
                  <span className="flex items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        trade.realized_pnl_usd >= 0 ? 'bg-[#30D158]' : 'bg-[#FF453A]'
                      }`}
                    />
                    {formatDateEu(trade.exit_date)} · Final Exit
                  </span>
                  <span className="font-medium text-[#F5F5F7]">
                    {formatPrice(trade.exit_price ?? trade.current_price, tradeCur)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Notes */}
          {(trade.dd_notes || trade.lessons_learned) && (
            <div className="glass-subcard space-y-2.5 rounded-lg p-3.5 text-xs">
              {trade.dd_notes && (
                <div>
                  <div className="text-[11px] font-medium text-[#8E8E93]">DD Notes</div>
                  <p className="mt-1 leading-relaxed text-[#D4D4D8]">{trade.dd_notes}</p>
                </div>
              )}
              {trade.lessons_learned && (
                <div className={trade.dd_notes ? 'border-t border-white/[0.07] pt-2' : ''}>
                  <div className="text-[11px] font-medium text-[#8E8E93]">Lessons Learned</div>
                  <p className="mt-1 leading-relaxed text-[#D4D4D8]">{trade.lessons_learned}</p>
                </div>
              )}
            </div>
          )}

          {/* Chart Screenshots */}
          <div className="glass-subcard grid grid-cols-2 gap-2.5 rounded-lg p-3.5">
            {[
              { label: 'Entry Chart', path: trade.entry_chart_path },
              { label: 'Exit Chart', path: trade.exit_chart_path },
            ].map((slot) => (
              <div key={slot.label} className="space-y-1.5">
                <div className="text-[11px] font-medium text-[#8E8E93]">{slot.label}</div>
                {slot.path ? (
                  <button
                    type="button"
                    onClick={() => onPreviewChart(slot.path!)}
                    className="block h-24 w-full overflow-hidden rounded-lg border border-white/10 transition-colors hover:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/40"
                    aria-label={`Preview ${slot.label}`}
                  >
                    <img
                      src={slot.path}
                      alt={slot.label}
                      className="h-full w-full object-cover"
                    />
                  </button>
                ) : (
                  <div className="flex h-24 flex-col items-center justify-center rounded-lg border border-dashed border-white/10 bg-black/30 text-[11px] text-[#636366]">
                    <ImageIcon className="mb-1 h-4 w-4 opacity-50" />
                    No chart
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Bottom Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-black/30 px-5 py-3.5">
          <button
            type="button"
            onClick={onEdit}
            className="btn-pro-ghost px-3 py-1.5 text-xs"
          >
            <Edit3 className="h-3.5 w-3.5" />
            Edit
          </button>

          {isActive && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onPartialExit}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <Scissors className="h-3.5 w-3.5" />
                Partial
              </button>
              <button
                type="button"
                onClick={onBuyback}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Buyback
              </button>
              <button
                type="button"
                onClick={onCloseTrade}
                className="btn-pro-primary px-3 py-1.5 text-xs"
              >
                <TrendingUp className="h-3.5 w-3.5" />
                Close
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
