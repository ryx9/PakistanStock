import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { Camera } from 'lucide-react';

interface EChartBoxProps {
  option: echarts.EChartsCoreOption;
  height?: number | string;
  filename?: string;
  title?: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  subHeader?: React.ReactNode;
  footer?: React.ReactNode;
  onPointClick?: (params: echarts.ECElementEvent) => void;
  onPointDoubleClick?: (params: echarts.ECElementEvent) => void;
  className?: string;
}

export function EChartBox({
  option,
  height = 360,
  filename = 'psx-chart',
  title,
  subtitle,
  headerRight,
  subHeader,
  footer,
  onPointClick,
  onPointDoubleClick,
  className = '',
}: EChartBoxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onPointClick);
  clickHandlerRef.current = onPointClick;
  const dblClickHandlerRef = useRef(onPointDoubleClick);
  dblClickHandlerRef.current = onPointDoubleClick;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    chart.on('click', (params) => {
      clickHandlerRef.current?.(params);
    });
    chart.on('dblclick', (params) => {
      dblClickHandlerRef.current?.(params);
    });

    let rafId = 0;
    const observer = new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (!chart.isDisposed()) {
          chart.resize();
        }
      });
    });
    observer.observe(el);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(option, { notMerge: true });
  }, [option]);

  const handleDownloadPng = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const dataUrl = chart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: '#0b161f',
    });
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${filename}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div
      className={`rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821]/90 overflow-hidden ${className}`}
    >
      {(title || subtitle || headerRight) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3.5 pb-2">
          <div>
            {title && <h3 className="text-sm font-semibold text-[#e7f0f3] tracking-tight">{title}</h3>}
            {subtitle && <p className="text-xs text-[#8ca3ae] mt-0.5">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-2">
            {headerRight}
            <button
              type="button"
              onClick={handleDownloadPng}
              title="Export chart as PNG"
              className="inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.16)] bg-[#11222d] px-2 py-1 text-[11px] font-medium text-[#b8cbd3] hover:text-white hover:border-[#48d5ad]/40 transition cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              PNG
            </button>
          </div>
        </div>
      )}
      {subHeader && (
        <div className="border-y border-[rgba(165,195,205,0.12)] bg-[#09141c]/75 px-4 py-2">
          {subHeader}
        </div>
      )}
      <div className="relative">
        {!title && !subtitle && !headerRight && (
          <button
            type="button"
            onClick={handleDownloadPng}
            title="Export chart as PNG"
            className="absolute right-3 top-2.5 z-10 inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.16)] bg-[#11222d]/90 px-2 py-1 text-[11px] font-medium text-[#b8cbd3] hover:text-white hover:border-[#48d5ad]/40 transition cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            PNG
          </button>
        )}
        <div ref={containerRef} style={{ width: '100%', height }} />
      </div>
      {footer && (
        <div className="border-t border-[rgba(165,195,205,0.12)] bg-[#0a1822] px-4 py-2.5">
          {footer}
        </div>
      )}
    </div>
  );
}
