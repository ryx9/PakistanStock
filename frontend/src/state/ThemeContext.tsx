import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export interface ThemePalette {
  bg: string;
  ink: string;
  gain: string;
  loss: string;
  border: string;
  hover: string;
  muted: string;
  fadedInk: string;
  subtleInk: string;
  isDark: boolean;
}

const STORAGE_KEY = 'psx_theme_v1';

const LIGHT_PALETTE: ThemePalette = {
  bg: '#FAFAF8',
  ink: '#1B1C1A',
  gain: '#137A4B',
  loss: '#B3362D',
  border: 'rgba(27, 28, 26, 0.12)',
  hover: 'rgba(27, 28, 26, 0.05)',
  muted: 'rgba(27, 28, 26, 0.68)',
  fadedInk: 'rgba(27, 28, 26, 0.42)',
  subtleInk: 'rgba(27, 28, 26, 0.18)',
  isDark: false,
};

const DARK_PALETTE: ThemePalette = {
  bg: '#141514',
  ink: '#E6E6E2',
  gain: '#4CBB85',
  loss: '#E8746A',
  border: 'rgba(230, 230, 226, 0.12)',
  hover: 'rgba(230, 230, 226, 0.05)',
  muted: 'rgba(230, 230, 226, 0.68)',
  fadedInk: 'rgba(230, 230, 226, 0.42)',
  subtleInk: 'rgba(230, 230, 226, 0.18)',
  isDark: true,
};

interface ThemeContextValue {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  palette: ThemePalette;
  setPreference: (next: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function resolveTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === 'system') {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return 'dark';
  }
  return pref;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    } catch {
      // ignore storage errors
    }
    return 'dark';
  });

  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(preference));

  useEffect(() => {
    const apply = (pref: ThemePreference) => {
      const next = resolveTheme(pref);
      setResolved(next);
      const root = document.documentElement;
      if (next === 'dark') {
        root.classList.add('dark');
        root.setAttribute('data-theme', 'dark');
      } else {
        root.classList.remove('dark');
        root.setAttribute('data-theme', 'light');
      }
    };
    apply(preference);

    if (preference !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => apply('system');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [preference]);

  const setPreference = (next: ThemePreference) => {
    setPreferenceState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const palette = useMemo(
    () => (resolved === 'dark' ? DARK_PALETTE : LIGHT_PALETTE),
    [resolved]
  );

  return (
    <ThemeContext.Provider value={{ preference, resolved, palette, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
