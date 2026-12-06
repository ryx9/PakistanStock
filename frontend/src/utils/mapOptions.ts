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

export function colorForMapValue(
  val: number | null | undefined,
  colorBy: string,
  threshold = 10,
  isMatched = true
): string {
  if (!isMatched) return '#16252e';
  if (val === null || val === undefined || !Number.isFinite(val)) return '#223642';

  if (isPercentileMapColor(colorBy)) {
    if (val >= 80) return '#1fa97f';
    if (val >= 60) return '#247f69';
    if (val >= 40) return '#233b45';
    if (val >= 20) return '#a14348';
    return '#d65254';
  }

  if (isDivergingMapColor(colorBy)) {
    const ratio = Math.max(-1, Math.min(1, val / Math.max(1, threshold)));
    if (ratio > 0.5) return '#1fa97f';
    if (ratio > 0.15) return '#247f69';
    if (ratio > 0) return '#275953';
    if (ratio < -0.5) return '#d65254';
    if (ratio < -0.15) return '#a14348';
    if (ratio < 0) return '#67363d';
    return '#233b45';
  }

  // Sequential blue-teal scale for RSI / Volatility / P/E / Dividend Yield
  if (val > 70) return '#2a7bb5';
  if (val > 40) return '#255c87';
  if (val > 15) return '#1f4463';
  return '#1a3247';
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
