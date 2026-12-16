import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api } from './api';

const PORTFOLIO_BLUR_STORAGE_KEY = 'wtj_portfolio_blur_v1';
const PNL_BLUR_STORAGE_KEY = 'wtj_pnl_blur_v1';

function readStoredFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeStoredFlag(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export interface PrivacyContextValue {
  blurPortfolio: boolean;
  blurPnl: boolean;
  toggleBlurPortfolio: () => void;
  toggleBlurPnl: () => void;
}

const PrivacyContext = createContext<PrivacyContextValue>({
  blurPortfolio: false,
  blurPnl: false,
  toggleBlurPortfolio: () => {},
  toggleBlurPnl: () => {},
});

export function PrivacyProvider({ children }: { children: ReactNode }) {
  const [blurPortfolio, setBlurPortfolio] = useState<boolean>(() =>
    readStoredFlag(PORTFOLIO_BLUR_STORAGE_KEY)
  );
  const [blurPnl, setBlurPnl] = useState<boolean>(() => readStoredFlag(PNL_BLUR_STORAGE_KEY));
  const touchedPortfolioRef = useRef(false);
  const touchedPnlRef = useRef(false);

  // Hydrate persisted preferences from the local server (survives Electron restarts & ephemeral ports)
  useEffect(() => {
    let cancelled = false;
    api
      .getPreferences()
      .then((prefs) => {
        if (cancelled) return;
        if (!touchedPortfolioRef.current) {
          setBlurPortfolio(Boolean(prefs.blurPortfolio));
          writeStoredFlag(PORTFOLIO_BLUR_STORAGE_KEY, Boolean(prefs.blurPortfolio));
        }
        if (!touchedPnlRef.current) {
          setBlurPnl(Boolean(prefs.blurPnl));
          writeStoredFlag(PNL_BLUR_STORAGE_KEY, Boolean(prefs.blurPnl));
        }
      })
      .catch(() => {
        // Fall back gracefully to localStorage if backend isn't reachable yet
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleBlurPortfolio = useCallback(() => {
    touchedPortfolioRef.current = true;
    setBlurPortfolio((prev) => {
      const next = !prev;
      writeStoredFlag(PORTFOLIO_BLUR_STORAGE_KEY, next);
      void api.updatePreferences({ blurPortfolio: next }).catch(() => {});
      return next;
    });
  }, []);

  const toggleBlurPnl = useCallback(() => {
    touchedPnlRef.current = true;
    setBlurPnl((prev) => {
      const next = !prev;
      writeStoredFlag(PNL_BLUR_STORAGE_KEY, next);
      void api.updatePreferences({ blurPnl: next }).catch(() => {});
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({
      blurPortfolio,
      blurPnl,
      toggleBlurPortfolio,
      toggleBlurPnl,
    }),
    [blurPortfolio, blurPnl, toggleBlurPortfolio, toggleBlurPnl]
  );

  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
}

export function usePrivacy(): PrivacyContextValue {
  return useContext(PrivacyContext);
}

export type BlurSize = 'hero' | 'md' | 'sm';

export function getBlurClass(blurred: boolean, size: BlurSize = 'md'): string {
  const base = 'inline-block transition-[filter,opacity] duration-200 ease-out';
  if (!blurred) return `${base} blur-0 opacity-100`;
  if (size === 'hero') return `${base} blur-[8px] opacity-80 select-none`;
  if (size === 'sm') return `${base} blur-[4px] opacity-65 select-none`;
  return `${base} blur-[6px] opacity-80 select-none`;
}
