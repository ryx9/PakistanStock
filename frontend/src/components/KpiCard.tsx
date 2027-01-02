import { ArrowDown, ArrowUp } from 'lucide-react';
import { pctColorClass } from '../utils/format';

interface KpiCardProps {
  label: string;
  value: string;
  subtext?: string;
  delta?: number | null;
  deltaText?: string;
  flat?: boolean;
  prominent?: boolean;
}

export function KpiCard({
  label,
  value,
  subtext,
  delta,
  deltaText,
  flat,
  prominent,
}: KpiCardProps) {
  const hasDelta = delta !== undefined && delta !== null && Number.isFinite(delta);
  const isUp = hasDelta && delta > 0;
  const isDown = hasDelta && delta < 0;

  return (
    <div
      className={
        flat
          ? 'px-3 py-3 min-w-0'
          : 'border-t border-[var(--border)] pt-3 pb-2 pr-4 min-w-0'
      }
    >
      <div className="text-[11px] font-medium uppercase tracking-[0.05em] text-muted truncate">
        {label}
      </div>
      <div
        className={`mt-1.5 leading-none font-semibold tracking-[-0.02em] text-[var(--ink)] tabular-nums whitespace-nowrap overflow-hidden text-ellipsis ${
          prominent ? 'text-[24px]' : 'text-[20px]'
        }`}
      >
        {value}
      </div>
      {(deltaText || subtext) && (
        <div
          className={`mt-1.5 text-[12px] leading-tight tabular-nums flex items-center gap-1 min-w-0 ${
            hasDelta ? pctColorClass(delta) : 'text-muted'
          }`}
        >
          {isUp && <ArrowUp className="w-3 h-3 shrink-0" aria-hidden />}
          {isDown && <ArrowDown className="w-3 h-3 shrink-0" aria-hidden />}
          <span className="truncate">{deltaText || subtext}</span>
        </div>
      )}
    </div>
  );
}
