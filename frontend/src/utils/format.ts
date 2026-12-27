export function fmtNumber(value: unknown, decimals = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function fmtCompactPKR(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  if (abs >= 1e12) return `PKR ${(num / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `PKR ${(num / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `PKR ${(num / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `PKR ${(num / 1e3).toFixed(1)}K`;
  return `PKR ${num.toFixed(0)}`;
}

export function fmtCompactNumber(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  if (abs >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
  return num.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

export function fmtPercent(value: unknown, decimals = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}${Math.abs(num).toFixed(decimals)}%`;
}

export function pctColorClass(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'text-muted';
  const num = Number(value);
  if (!Number.isFinite(num)) return 'text-muted';
  if (num > 0) return 'text-gain';
  if (num < 0) return 'text-loss';
  return 'text-muted';
}

export function downloadCsv(
  rows: Array<Record<string, unknown>>,
  columns: string[],
  filename: string
): void {
  const escapeCell = (raw: unknown): string => {
    if (raw === null || raw === undefined) return '';
    let text = String(raw);
    if (/^\s*[=+\-@]/.test(text)) {
      text = `'${text}`;
    }
    if (/[",\n\r]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };
  const header = columns.map(escapeCell).join(',');
  const body = rows
    .map((row) => columns.map((col) => escapeCell(row[col])).join(','))
    .join('\n');
  const blob = new Blob(['\uFEFF' + header + '\n' + body], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
