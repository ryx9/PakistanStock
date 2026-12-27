import { pctColorClass } from '../utils/format';

interface KpiCardProps {
  label: string;
  value: string;
  subtext?: string;
  delta?: number | null;
  deltaText?: string;
  flat?: boolean;
}

export function KpiCard({ label, value, subtext, delta, deltaText, flat }: KpiCardProps) {
  return (
    <div className={flat ? 'px-3 py-2.5 min-w-0' : 'border-b border-[var(--border)] py-2.5 pr-4 min-w-0'}>
      <div className="text-[11px] font-medium uppercase tracking-[0.04em] text-muted truncate">
        {label}
      </div>
      <div className="mt-1 text-[17px] leading-tight font-semibold text-[var(--ink)] tabular-nums whitespace-nowrap overflow-hidden text-ellipsis">
        {value}
      </div>
      {(deltaText || subtext) && (
        <div
          className={`mt-1 text-[12px] leading-tight tabular-nums truncate ${
            delta !== undefined ? pctColorClass(delta) : 'text-muted'
          }`}
        >
          {deltaText || subtext}
        </div>
      )}
    </div>
  );
}
