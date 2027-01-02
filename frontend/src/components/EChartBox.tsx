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
  borderless?: boolean;
  isLoading?: boolean;
  isEmpty?: boolean;
  emptyMessage?: string;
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
  borderless = false,
  isLoading = false,
  isEmpty = false,
  emptyMessage = 'No data available for this range.',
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
    if (!el || isLoading || isEmpty) return;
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
  }, [isLoading, isEmpty]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || isLoading || isEmpty) return;
    const mergedOption: echarts.EChartsCoreOption = {
      backgroundColor: 'transparent',
      textStyle: {
        fontFamily: 'IBM Plex Sans, system-ui, sans-serif',
        color: palette.ink,
      },
      ...option,
    };
    chart.setOption(mergedOption, { notMerge: true });
  }, [option, palette, isLoading, isEmpty]);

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
    <div
      className={`${
        borderless ? 'border-t border-[var(--border)] pt-3' : 'terminal-panel overflow-hidden'
      } ${className}`}
    >
      {(title || subtitle || headerRight) && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 ${
            borderless ? 'pb-2' : 'px-4 pt-3.5 pb-2.5'
          }`}
        >
          <div className="min-w-0">
            {title && (
              <h3 className="text-[14px] font-semibold text-[var(--ink)] tracking-[-0.01em] leading-snug">
                {title}
              </h3>
            )}
            {subtitle && <p className="text-[12px] text-muted mt-0.5">{subtitle}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {headerRight}
            {!isLoading && !isEmpty && (
              <button
                type="button"
                onClick={handleDownloadPng}
                title="Export chart as PNG"
                aria-label="Export chart as PNG"
                className="terminal-ghost h-7 inline-flex items-center gap-1 px-2 text-[12px] cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">PNG</span>
              </button>
            )}
          </div>
        </div>
      )}
      {subHeader && (
        <div className={`${borderless ? 'py-2' : 'px-4 py-2'} border-t border-[var(--border-subtle)]`}>
          {subHeader}
        </div>
      )}
      <div className={`relative ${borderless ? 'pt-1' : 'px-2 pb-2'}`}>
        {!title && !subtitle && !headerRight && !isLoading && !isEmpty && (
          <button
            type="button"
            onClick={handleDownloadPng}
            title="Export chart as PNG"
            aria-label="Export chart as PNG"
            className="terminal-ghost absolute right-2 top-2 z-10 h-7 inline-flex items-center gap-1 px-2 text-[12px] bg-[var(--bg)] cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            PNG
          </button>
        )}
        {isLoading ? (
          <div style={{ height }} className="w-full p-2 flex flex-col justify-end gap-2">
            <div className="terminal-skeleton w-full h-full" />
          </div>
        ) : isEmpty ? (
          <div
            style={{ height }}
            className="w-full flex items-center justify-center text-[13px] text-muted"
          >
            {emptyMessage}
          </div>
        ) : (
          <div ref={containerRef} style={{ width: '100%', height }} />
        )}
      </div>
      {footer && (
        <div className={`border-t border-[var(--border-subtle)] ${borderless ? 'pt-2.5' : 'px-4 py-2.5'}`}>
          {footer}
        </div>
      )}
    </div>
  );
}
