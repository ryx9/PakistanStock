import { pctColorClass } from '../utils/format';

interface KpiCardProps {
  label: string;
  value: string;
  subtext?: string;
  delta?: number | null;
  deltaText?: string;
}

export function KpiCard({ label, value, subtext, delta, deltaText }: KpiCardProps) {
  return (
    <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-gradient-to-br from-[#11232e] to-[#0c1821] px-4 py-3.5">
      <div className="text-[11px] font-medium uppercase tracking-wider text-[#8ca3ae]">{label}</div>
      <div className="mt-1 text-xl font-semibold text-[#eef5f7] font-mono-num tracking-tight">
        {value}
      </div>
      {(deltaText || subtext) && (
        <div
          className={`mt-1 text-xs font-mono-num ${
            delta !== undefined ? pctColorClass(delta) : 'text-[#8ca3ae]'
          }`}
        >
          {deltaText || subtext}
        </div>
      )}
    </div>
  );
}
