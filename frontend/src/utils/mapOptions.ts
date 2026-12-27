import type { ThemePalette } from '../state/ThemeContext';
import { hexAlpha } from './themeChart';
import { fmtNumber, fmtPercent } from './format';

export const MAP_SIZE_OPTIONS = [
  { value: 'Market cap', label: 'Market cap' },
  { value: '30-day average volume', label: 'Volume (30d avg)' },
  { value: 'Estimated daily value', label: 'Traded value (Price × Vol)' },
  { value: 'Return percentile', label: 'Return percentile (0–100)' },
  { value: 'Return magnitude (%)', label: 'Return magnitude (%)' },
  { value: 'Free float', label: 'Free float' },
  { value: 'Equal weight', label: 'Equal weight' },
] as const;

export const MAP_COLOR_OPTIONS = [
  { value: 'Period return', label: 'Period return (%)' },
  { value: 'Return percentile', label: 'Return percentile (0–100)' },
  { value: 'Daily change', label: 'Daily change (%)' },
  { value: 'Volatility (1Y)', label: 'Volatility (1Y)' },
  { value: 'RSI (14)', label: 'RSI (14)' },
  { value: 'Distance from SMA 50', label: 'Distance from SMA 50' },
  { value: 'P/E', label: 'P/E ratio' },
  { value: 'Dividend yield', label: 'Dividend yield (%)' },
] as const;

export function isDivergingMapColor(colorBy: string): boolean {
  return (
    colorBy === 'Period return' ||
    colorBy === 'Daily change' ||
    colorBy === 'Distance from SMA 50'
  );
}

export function isPercentileMapColor(colorBy: string): boolean {
  return colorBy === 'Return percentile';
}

/**
 * Color treemap/heatmap cells strictly using the 4 theme tokens:
 * - Returns/direction: gain/loss at varying opacity
 * - Non-return metrics: shades of text color at varying opacity
 */
export function colorForMapValue(
  val: number | null | undefined,
  colorBy: string,
  threshold = 10,
  isMatched = true,
  palette?: ThemePalette
): string {
  const ink = palette?.ink || '#E6E6E2';
  const gain = palette?.gain || '#4CBB85';
  const loss = palette?.loss || '#E8746A';

  if (!isMatched) return hexAlpha(ink, 0.04);
  if (val === null || val === undefined || !Number.isFinite(val)) return hexAlpha(ink, 0.08);

  if (isPercentileMapColor(colorBy)) {
    if (val >= 80) return hexAlpha(gain, 0.72);
    if (val >= 60) return hexAlpha(gain, 0.44);
    if (val >= 40) return hexAlpha(ink, 0.14);
    if (val >= 20) return hexAlpha(loss, 0.44);
    return hexAlpha(loss, 0.72);
  }

  if (isDivergingMapColor(colorBy)) {
    const ratio = Math.max(-1, Math.min(1, val / Math.max(1, threshold)));
    if (ratio > 0.5) return hexAlpha(gain, 0.72);
    if (ratio > 0.15) return hexAlpha(gain, 0.44);
    if (ratio > 0) return hexAlpha(gain, 0.22);
    if (ratio < -0.5) return hexAlpha(loss, 0.72);
    if (ratio < -0.15) return hexAlpha(loss, 0.44);
    if (ratio < 0) return hexAlpha(loss, 0.22);
    return hexAlpha(ink, 0.12);
  }

  // Non-return metrics: shades of text color
  if (val > 70) return hexAlpha(ink, 0.42);
  if (val > 40) return hexAlpha(ink, 0.28);
  if (val > 15) return hexAlpha(ink, 0.18);
  return hexAlpha(ink, 0.09);
}

/** High-contrast label color for a given map cell value/theme. */
export function mapLabelColor(
  val: number | null | undefined,
  colorBy: string,
  threshold = 10,
  palette?: ThemePalette
): string {
  const ink = palette?.ink || '#E6E6E2';
  const bg = palette?.bg || '#141514';
  const isDark = palette?.isDark ?? true;
  if (val === null || val === undefined || !Number.isFinite(val)) return ink;
  if (!isDark && (isDivergingMapColor(colorBy) || isPercentileMapColor(colorBy))) {
    const strongPos = isPercentileMapColor(colorBy)
      ? val >= 80
      : val / Math.max(1, threshold) > 0.5;
    const strongNeg = isPercentileMapColor(colorBy)
      ? val < 20
      : val / Math.max(1, threshold) < -0.5;
    if (strongPos || strongNeg) return bg;
  }
  return ink;
}

export function formatMapMetric(
  val: number | null | undefined,
  colorBy: string,
  compact = true
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (isPercentileMapColor(colorBy)) {
    return compact ? `P${Math.round(val)}` : `${fmtNumber(val, 1)}th pct`;
  }
  if (isDivergingMapColor(colorBy) || colorBy === 'Volatility (1Y)' || colorBy === 'Dividend yield') {
    return fmtPercent(val, compact ? 1 : 2);
  }
  return fmtNumber(val, compact ? 1 : 2);
}
