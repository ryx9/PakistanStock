import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { Camera } from 'lucide-react';
import { useTheme } from '../state/ThemeContext';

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
  const { palette } = useTheme();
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
    const mergedOption: echarts.EChartsCoreOption = {
      backgroundColor: 'transparent',
      textStyle: {
        fontFamily: 'IBM Plex Sans, system-ui, sans-serif',
        color: palette.ink,
      },
      ...option,
    };
    chart.setOption(mergedOption, { notMerge: true });
  }, [option, palette]);

  const handleDownloadPng = () => {
    const chart = chartRef.current;
    if (!chart) return;
    const dataUrl = chart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: palette.bg,
    });
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${filename}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div className={`terminal-panel overflow-hidden ${className}`}>
      {(title || subtitle || headerRight) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3 pb-2 border-b border-[var(--border)]">
          <div className="min-w-0">
            {title && (
              <h3 className="text-[14px] font-semibold text-[var(--ink)] tracking-tight leading-snug">
                {title}
              </h3>
            )}
            {subtitle && <p className="text-[12px] text-muted mt-0.5">{subtitle}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {headerRight}
            <button
              type="button"
              onClick={handleDownloadPng}
              title="Export chart as PNG"
              aria-label="Export chart as PNG"
              className="terminal-btn h-7 inline-flex items-center gap-1 px-2 text-[12px] cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              PNG
            </button>
          </div>
        </div>
      )}
      {subHeader && (
        <div className="border-b border-[var(--border)] px-3 py-2">{subHeader}</div>
      )}
      <div className="relative p-1">
        {!title && !subtitle && !headerRight && (
          <button
            type="button"
            onClick={handleDownloadPng}
            title="Export chart as PNG"
            aria-label="Export chart as PNG"
            className="terminal-btn absolute right-2 top-2 z-10 h-7 inline-flex items-center gap-1 px-2 text-[12px] bg-[var(--bg)] cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            PNG
          </button>
        )}
        <div ref={containerRef} style={{ width: '100%', height }} />
      </div>
      {footer && (
        <div className="border-t border-[var(--border)] px-3 py-2">{footer}</div>
      )}
    </div>
  );
}
