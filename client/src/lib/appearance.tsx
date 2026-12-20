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

export type BackgroundMode = 'default' | 'custom';
export type ThemeMode = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export const MIN_PANEL_OPACITY = 20;
export const MAX_PANEL_OPACITY = 100;
export const DEFAULT_PANEL_OPACITY = 72;

const PREFS_STORAGE_KEY = 'wtj_background_prefs_v1';
const MAX_WALLPAPER_BYTES = 20 * 1024 * 1024; // 20 MB

function clampPanelOpacity(value: unknown, fallback = DEFAULT_PANEL_OPACITY): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_PANEL_OPACITY, Math.max(MIN_PANEL_OPACITY, Math.round(num)));
}

function normalizeThemeMode(value: unknown, fallback: ThemeMode = 'dark'): ThemeMode {
  return value === 'dark' || value === 'light' || value === 'system' ? value : fallback;
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyThemeAttr(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  const isDesktop = typeof window !== 'undefined' && Boolean(window.apexDesktop?.isDesktop);
  const isMacDesktop = isDesktop && window.apexDesktop?.platform === 'darwin';
  const hasTitleBarOverlay = isDesktop && !isMacDesktop;
  document.documentElement.dataset.titlebarOverlay = hasTitleBarOverlay ? 'true' : 'false';
  document.documentElement.dataset.macTitlebar = isMacDesktop ? 'true' : 'false';
  if (hasTitleBarOverlay) {
    window.apexDesktop?.setTitleBarTheme?.(resolved);
  }
}

function applyPanelOpacityVars(panelOpacity: number): void {
  if (typeof document === 'undefined') return;
  const clamped = clampPanelOpacity(panelOpacity);
  const panelAlpha = clamped / 100;
  const headerAlpha =
    clamped <= DEFAULT_PANEL_OPACITY
      ? 0.34 + ((clamped - MIN_PANEL_OPACITY) / (DEFAULT_PANEL_OPACITY - MIN_PANEL_OPACITY)) * (0.78 - 0.34)
      : 0.78 + ((clamped - DEFAULT_PANEL_OPACITY) / (MAX_PANEL_OPACITY - DEFAULT_PANEL_OPACITY)) * (1 - 0.78);
  document.documentElement.style.setProperty('--glass-panel-alpha', panelAlpha.toFixed(3));
  document.documentElement.style.setProperty('--glass-header-alpha', headerAlpha.toFixed(3));
}

interface StoredPrefs {
  themeMode: ThemeMode;
  mode: BackgroundMode;
  softBlur: boolean;
  imageUrl: string | null;
  imageName: string | null;
  panelOpacity: number;
}

function readStoredPrefs(): StoredPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) {
      return {
        themeMode: 'dark',
        mode: 'default',
        softBlur: true,
        imageUrl: null,
        imageName: null,
        panelOpacity: DEFAULT_PANEL_OPACITY,
      };
    }
    const parsed = JSON.parse(raw) as Partial<StoredPrefs>;
    return {
      themeMode: normalizeThemeMode(parsed.themeMode, 'dark'),
      mode: parsed.mode === 'custom' ? 'custom' : 'default',
      softBlur: typeof parsed.softBlur === 'boolean' ? parsed.softBlur : true,
      imageUrl: typeof parsed.imageUrl === 'string' ? parsed.imageUrl : null,
      imageName: typeof parsed.imageName === 'string' ? parsed.imageName : null,
      panelOpacity: clampPanelOpacity(parsed.panelOpacity, DEFAULT_PANEL_OPACITY),
    };
  } catch {
    return {
      themeMode: 'dark',
      mode: 'default',
      softBlur: true,
      imageUrl: null,
      imageName: null,
      panelOpacity: DEFAULT_PANEL_OPACITY,
    };
  }
}

function writeStoredPrefs(prefs: StoredPrefs): void {
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export interface AppearanceContextValue {
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  systemTheme: ResolvedTheme;
  mode: BackgroundMode;
  softBlur: boolean;
  imageUrl: string | null;
  imageName: string | null;
  panelOpacity: number;
  setThemeMode: (mode: ThemeMode) => void;
  setMode: (mode: BackgroundMode) => void;
  toggleSoftBlur: () => void;
  setPanelOpacity: (opacity: number) => void;
  setCustomImage: (file: File) => Promise<void>;
  removeCustomImage: () => Promise<void>;
}

const AppearanceContext = createContext<AppearanceContextValue>({
  themeMode: 'dark',
  resolvedTheme: 'dark',
  systemTheme: 'dark',
  mode: 'default',
  softBlur: true,
  imageUrl: null,
  imageName: null,
  panelOpacity: DEFAULT_PANEL_OPACITY,
  setThemeMode: () => {},
  setMode: () => {},
  toggleSoftBlur: () => {},
  setPanelOpacity: () => {},
  setCustomImage: async () => {},
  removeCustomImage: async () => {},
});

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(() => readStoredPrefs(), []);
  const [themeMode, setThemeModeState] = useState<ThemeMode>(initial.themeMode);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const [mode, setModeState] = useState<BackgroundMode>(initial.mode);
  const [softBlur, setSoftBlur] = useState<boolean>(initial.softBlur);
  const [imageUrl, setImageUrl] = useState<string | null>(initial.imageUrl);
  const [imageName, setImageName] = useState<string | null>(initial.imageName);
  const [panelOpacity, setPanelOpacityState] = useState<number>(initial.panelOpacity);

  const touchedThemeRef = useRef(false);
  const touchedModeRef = useRef(false);
  const touchedSoftBlurRef = useRef(false);
  const touchedImageRef = useRef(false);
  const touchedOpacityRef = useRef(false);
  const opacitySaveTimerRef = useRef<number | null>(null);

  const resolvedTheme: ResolvedTheme = themeMode === 'system' ? systemTheme : themeMode;

  // Listen to Windows / OS color-scheme changes in real time
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(prefers-color-scheme: light)');
    const handleChange = () => {
      setSystemTheme(mql.matches ? 'light' : 'dark');
    };
    handleChange();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql.removeEventListener('change', handleChange);
    }
    mql.addListener(handleChange);
    return () => mql.removeListener(handleChange);
  }, []);

  // Apply resolved theme attribute to <html> immediately
  useEffect(() => {
    applyThemeAttr(resolvedTheme);
  }, [resolvedTheme]);

  // Keep CSS variables synced immediately with panelOpacity
  useEffect(() => {
    applyPanelOpacityVars(panelOpacity);
  }, [panelOpacity]);

  // Hydrate from local server (persists across Electron restarts and ephemeral ports)
  useEffect(() => {
    let cancelled = false;
    api
      .getPreferences()
      .then((prefs) => {
        if (cancelled) return;
        if (!touchedThemeRef.current) {
          setThemeModeState(normalizeThemeMode(prefs.themeMode, 'dark'));
        }
        if (!touchedModeRef.current) {
          setModeState(prefs.backgroundMode === 'custom' ? 'custom' : 'default');
        }
        if (!touchedSoftBlurRef.current) {
          setSoftBlur(Boolean(prefs.backgroundSoftBlur));
        }
        if (!touchedImageRef.current) {
          setImageUrl(prefs.backgroundImagePath);
          setImageName(prefs.backgroundImageName);
        }
        if (!touchedOpacityRef.current) {
          setPanelOpacityState(clampPanelOpacity(prefs.panelOpacity, DEFAULT_PANEL_OPACITY));
        }
      })
      .catch(() => {
        // Fall back gracefully to localStorage if backend isn't reachable yet
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (opacitySaveTimerRef.current !== null) {
        window.clearTimeout(opacitySaveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    writeStoredPrefs({ themeMode, mode, softBlur, imageUrl, imageName, panelOpacity });
  }, [themeMode, mode, softBlur, imageUrl, imageName, panelOpacity]);

  const setThemeMode = useCallback((nextThemeMode: ThemeMode) => {
    touchedThemeRef.current = true;
    setThemeModeState(nextThemeMode);
    void api.updatePreferences({ themeMode: nextThemeMode }).catch(() => {});
  }, []);

  const setMode = useCallback((nextMode: BackgroundMode) => {
    touchedModeRef.current = true;
    setModeState(nextMode);
    void api.updatePreferences({ backgroundMode: nextMode }).catch(() => {});
  }, []);

  const toggleSoftBlur = useCallback(() => {
    touchedSoftBlurRef.current = true;
    setSoftBlur((prev) => {
      const next = !prev;
      void api.updatePreferences({ backgroundSoftBlur: next }).catch(() => {});
      return next;
    });
  }, []);

  const setPanelOpacity = useCallback((rawOpacity: number) => {
    const next = clampPanelOpacity(rawOpacity);
    touchedOpacityRef.current = true;
    setPanelOpacityState(next);
    if (opacitySaveTimerRef.current !== null) {
      window.clearTimeout(opacitySaveTimerRef.current);
    }
    opacitySaveTimerRef.current = window.setTimeout(() => {
      opacitySaveTimerRef.current = null;
      void api.updatePreferences({ panelOpacity: next }).catch(() => {});
    }, 180);
  }, []);

  const setCustomImage = useCallback(async (file: File) => {
    if (!file.type.startsWith('image/')) {
      throw new Error('Please choose a valid image file (PNG, JPG, WebP, or AVIF).');
    }
    if (file.size > MAX_WALLPAPER_BYTES) {
      throw new Error('Background image must be 20 MB or smaller.');
    }
    const updated = await api.uploadBackgroundImage(file);
    touchedImageRef.current = true;
    touchedModeRef.current = true;
    setImageUrl(updated.backgroundImagePath);
    setImageName(updated.backgroundImageName);
    setModeState(updated.backgroundMode);
  }, []);

  const removeCustomImage = useCallback(async () => {
    const updated = await api.deleteBackgroundImage();
    touchedImageRef.current = true;
    touchedModeRef.current = true;
    setImageUrl(updated.backgroundImagePath);
    setImageName(updated.backgroundImageName);
    setModeState(updated.backgroundMode);
  }, []);

  const value = useMemo(
    () => ({
      themeMode,
      resolvedTheme,
      systemTheme,
      mode,
      softBlur,
      imageUrl,
      imageName,
      panelOpacity,
      setThemeMode,
      setMode,
      toggleSoftBlur,
      setPanelOpacity,
      setCustomImage,
      removeCustomImage,
    }),
    [
      themeMode,
      resolvedTheme,
      systemTheme,
      mode,
      softBlur,
      imageUrl,
      imageName,
      panelOpacity,
      setThemeMode,
      setMode,
      toggleSoftBlur,
      setPanelOpacity,
      setCustomImage,
      removeCustomImage,
    ]
  );

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export function useAppearance(): AppearanceContextValue {
  return useContext(AppearanceContext);
}
