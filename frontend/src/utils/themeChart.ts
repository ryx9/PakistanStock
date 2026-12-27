import type { ThemePalette } from '../state/ThemeContext';

/** Convert one of our 4 hex tokens to rgba(r,g,b,alpha). */
export function hexAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

/** Pre-blend a foreground hex color over a background hex color into a solid #RRGGBB string. */
export function blendHex(fgHex: string, bgHex: string, alpha: number): string {
  const parse = (hex: string): [number, number, number] => {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return [128, 128, 128];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };
  const a = Math.max(0, Math.min(1, alpha));
  const [fr, fg, fb] = parse(fgHex);
  const [br, bg, bb] = parse(bgHex);
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(fr * a + br * (1 - a))}${toHex(fg * a + bg * (1 - a))}${toHex(fb * a + bb * (1 - a))}`;
}

/** Base ECharts tooltip styling matched strictly to theme tokens. */
export function chartTooltipStyle(palette: ThemePalette) {
  return {
    backgroundColor: palette.bg,
    borderColor: palette.border,
    borderWidth: 1,
    textStyle: {
      color: palette.ink,
      fontFamily: 'IBM Plex Sans, system-ui, sans-serif',
      fontSize: 12,
    },
    extraCssText: 'box-shadow: none; border-radius: 4px;',
  };
}

/** Neutral series styling using solid / faded / dashed text color. */
export function neutralLineStyle(palette: ThemePalette, index: number) {
  if (index === 0) {
    return { color: palette.ink, lineStyle: { color: palette.ink, width: 2, type: 'solid' as const } };
  }
  if (index === 1) {
    return {
      color: hexAlpha(palette.ink, 0.58),
      lineStyle: { color: hexAlpha(palette.ink, 0.58), width: 1.75, type: 'dashed' as const },
    };
  }
  if (index === 2) {
    return {
      color: hexAlpha(palette.ink, 0.36),
      lineStyle: { color: hexAlpha(palette.ink, 0.36), width: 1.5, type: 'solid' as const },
    };
  }
  return {
    color: hexAlpha(palette.ink, 0.72),
    lineStyle: {
      color: hexAlpha(palette.ink, 0.72),
      width: 1.35,
      type: index % 2 === 0 ? ('dotted' as const) : ('dashed' as const),
    },
  };
}
