'use client';

import { useEffect, useState } from 'react';

export const THEME_COOKIE = 'sn_theme';

/**
 * Light/dark switch. The choice is a cookie so the root layout renders it on <html data-theme> on the server:
 * no flash of the wrong theme and no hydration mismatch.
 */
export function ThemeToggle({ labelLight, labelDark }: { labelLight: string; labelDark: string }) {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  }, []);

  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
    setTheme(next);
  }

  return (
    <button type="button" className="btn btn-small theme-toggle" onClick={toggle} aria-pressed={theme === 'dark'}>
      {theme === 'dark' ? labelLight : labelDark}
    </button>
  );
}
