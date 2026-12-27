import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertTriangle, ChevronDown, ChevronUp, RotateCcw, Send } from 'lucide-react';
import { api } from '../api';
import { useAppState } from '../state/AppStateContext';
import type { AiChatMessage, AiScope } from '../types';

export interface AiAnalystPanelProps {
  scope: AiScope;
  symbol?: string;
  sector?: string;
  entities?: string[];
  compact?: boolean;
}

interface ChatTurn extends AiChatMessage {
  model?: string;
  totalTokens?: number;
}

const PROMPT_PRESETS: Record<AiScope, Array<{ label: string; prompt: string }>> = {
  stock: [
    { label: 'Trend & momentum', prompt: 'Summarize the price trend, technical momentum, and key risk caveats for this stock.' },
    { label: 'MA & RSI alignment', prompt: 'Evaluate SMA 20/50/200 alignment, Bollinger Bands, RSI-14, and MACD signals.' },
    { label: 'Peer comparison', prompt: 'How does this stock compare against its top sector peers on return, P/E, and dividend yield?' },
    { label: 'Volatility & drawdown', prompt: 'Assess realized volatility, max drawdown, 52-week position, and any flagged anomaly bars.' },
  ],
  sector: [
    { label: 'Sector rotation & breadth', prompt: 'Summarize sector momentum, SMA-50/200 breadth, and top leaders vs laggards.' },
    { label: 'Valuation dispersion', prompt: 'Compare return dispersion, P/E multiples, and dividend yields across constituents.' },
    { label: 'Risk & concentration', prompt: 'Highlight market-cap concentration and notable outliers in this sector view.' },
  ],
  compare: [
    { label: 'Rank risk & return', prompt: 'Rank the compared entities by return, annualized volatility, and maximum drawdown.' },
    { label: 'Spot divergences', prompt: 'Highlight relative strength divergences and key trade-offs across the compared names.' },
  ],
  market: [
    { label: 'Market breadth & leadership', prompt: 'Summarize overall PSX breadth, cap-weighted vs equal-weighted divergence, and sector leadership.' },
    { label: 'Gainers vs decliners', prompt: 'Analyze today/period sector rotation and standout gainers vs decliners.' },
  ],
};

function formatScopeLabel(
  scope: AiScope,
  range: string,
  symbol?: string,
  sector?: string,
  entities?: string[]
): string {
  if (scope === 'stock') return `Stock · ${symbol || '—'} · ${range}`;
  if (scope === 'sector') return sector ? `Sector · ${sector} · ${range}` : `All Sectors · ${range}`;
  if (scope === 'compare') return `Compare (${entities?.length ?? 0}) · ${range}`;
  return `Market · ${range}`;
}

export function AiAnalystPanel({
  scope,
  symbol,
  sector,
  entities,
  compact = false,
}: AiAnalystPanelProps) {
  const { range, customStart, customEnd } = useAppState();
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [disclaimer, setDisclaimer] = useState('Descriptive analysis only — not investment advice.');
  const [lastContextSummary, setLastContextSummary] = useState<Record<string, unknown> | null>(null);
  const [lastContextLabel, setLastContextLabel] = useState<string | null>(null);
  const [showContext, setShowContext] = useState(false);

  const listEndRef = useRef<HTMLDivElement | null>(null);

  const statusQuery = useQuery({
    queryKey: ['ai-status'],
    queryFn: api.aiStatus,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!selectedModel && statusQuery.data?.default_model) {
      setSelectedModel(statusQuery.data.default_model);
    }
  }, [selectedModel, statusQuery.data?.default_model]);

  const contextKey = useMemo(
    () => `${scope}:${symbol || ''}:${sector || ''}:${(entities || []).join(',')}`,
    [scope, symbol, sector, entities]
  );

  useEffect(() => {
    setMessages([]);
    setLastContextSummary(null);
    setLastContextLabel(null);
    setShowContext(false);
  }, [contextKey]);

  const analyzeMutation = useMutation({
    mutationFn: async (nextMessages: ChatTurn[]) => {
      const recent = nextMessages.slice(-6).map((m) => ({
        role: m.role,
        content: m.content.length > 900 ? `${m.content.slice(0, 885)}...[truncated]` : m.content,
      }));
      return api.aiAnalyze({
        scope,
        symbol,
        sector,
        entities,
        range,
        start: range === 'Custom' ? customStart : undefined,
        end: range === 'Custom' ? customEnd : undefined,
        model: selectedModel || undefined,
        messages: recent,
      });
    },
    onSuccess: (res) => {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.answer,
          model: res.model,
          totalTokens: typeof res.usage?.total_tokens === 'number' ? res.usage.total_tokens : undefined,
        },
      ]);
      setDisclaimer(res.disclaimer);
      setLastContextSummary(res.context_summary);
      setLastContextLabel(res.context_label);
    },
  });

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, analyzeMutation.isPending]);

  const sendMessage = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || analyzeMutation.isPending) return;
    if (statusQuery.data && !statusQuery.data.configured) return;
    const nextConversation = [...messages, { role: 'user' as const, content: trimmed }];
    setMessages(nextConversation);
    setInput('');
    analyzeMutation.mutate(nextConversation);
  };

  const scopeLabel = formatScopeLabel(scope, range, symbol, sector, entities);
  const presets = PROMPT_PRESETS[scope];
  const isConfigured = statusQuery.data?.configured ?? true;
  const models = statusQuery.data?.models ?? [];

  return (
    <div className={`flex flex-col ${compact ? 'h-full' : 'space-y-3'}`}>
      <div className={`flex flex-wrap items-center justify-between gap-2 ${compact ? 'pb-2 border-b border-[var(--border)]' : ''}`}>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
          <span className="font-medium text-[var(--ink)]">{scopeLabel}</span>
          {statusQuery.data && (
            <span>
              ·{' '}
              {statusQuery.data.configured
                ? `${statusQuery.data.key_count} key${statusQuery.data.key_count === 1 ? '' : 's'} configured`
                : 'No Groq key'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {models.length > 0 && (
            <select
              value={selectedModel || models[0]}
              onChange={(e) => setSelectedModel(e.target.value)}
              title="Select model"
              className="terminal-input h-7 px-2 text-[12px]"
            >
              {models.map((modelId) => (
                <option key={modelId} value={modelId}>
                  {modelId}
                </option>
              ))}
            </select>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                analyzeMutation.reset();
              }}
              className="terminal-btn h-7 inline-flex items-center gap-1 px-2 text-[12px] cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          )}
        </div>
      </div>

      {statusQuery.data && !isConfigured && (
        <div className="terminal-panel p-3 text-[13px] flex items-start gap-2 my-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--ink)]" />
          <div>
            <div className="font-semibold">Groq API key not configured</div>
            <p className="text-muted text-[12px] mt-0.5">
              Set <code className="tabular-nums">GROQ_KEY_1</code> in <code>.env</code> and restart the backend.
            </p>
          </div>
        </div>
      )}

      <div className={`flex-1 overflow-y-auto space-y-2.5 ${compact ? 'py-2 min-h-[220px]' : 'max-h-[420px] min-h-[140px]'}`}>
        {messages.length === 0 ? (
          <div className="py-2 space-y-2.5">
            <p className="text-[13px] text-muted">
              Runs only when you send a prompt. Sends compact snapshot metrics and technicals for{' '}
              <span className="text-[var(--ink)] font-medium">{scopeLabel}</span>.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={!isConfigured || analyzeMutation.isPending}
                  onClick={() => sendMessage(preset.prompt)}
                  className="terminal-btn px-2.5 py-1 text-[12px] cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, idx) => (
            <div
              key={idx}
              className={`border-b border-[var(--border)] py-2.5 text-[13px] leading-relaxed ${
                msg.role === 'user' ? 'bg-[var(--hover)] px-3 rounded-[4px]' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1 text-[11px] uppercase tracking-wider text-muted">
                <span className="font-semibold">{msg.role === 'user' ? 'You' : 'Analyst'}</span>
                {msg.model && (
                  <span className="tabular-nums">
                    {msg.model}
                    {msg.totalTokens ? ` · ${msg.totalTokens} tok` : ''}
                  </span>
                )}
              </div>
              {msg.role === 'user' ? (
                <p className="whitespace-pre-wrap">{msg.content}</p>
              ) : (
                <div className="space-y-2">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      h1: ({ children }) => <h3 className="text-[14px] font-semibold mt-2 first:mt-0">{children}</h3>,
                      h2: ({ children }) => <h4 className="text-[13px] font-semibold mt-2 first:mt-0">{children}</h4>,
                      h3: ({ children }) => <h5 className="text-[13px] font-semibold mt-1.5 first:mt-0">{children}</h5>,
                      p: ({ children }) => <p className="text-[13px] leading-relaxed">{children}</p>,
                      ul: ({ children }) => <ul className="list-disc pl-4 space-y-1">{children}</ul>,
                      ol: ({ children }) => <ol className="list-decimal pl-4 space-y-1">{children}</ol>,
                      code: ({ children }) => <code className="px-1 border border-[var(--border)] rounded-[3px] text-[12px] tabular-nums">{children}</code>,
                      table: ({ children }) => (
                        <div className="overflow-x-auto my-2 border border-[var(--border)] rounded-[4px]">
                          <table className="terminal-table">{children}</table>
                        </div>
                      ),
                    }}
                  >
                    {msg.content}
                  </ReactMarkdown>
                </div>
              )}
            </div>
          ))
        )}

        {analyzeMutation.isPending && (
          <div className="py-2 text-[12px] text-muted">Analyzing {scopeLabel}…</div>
        )}

        {analyzeMutation.isError && (
          <div className="terminal-panel p-2.5 text-[12px] flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--ink)]" />
            <span>{analyzeMutation.error instanceof Error ? analyzeMutation.error.message : 'Analysis failed.'}</span>
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {lastContextSummary && (
        <div className="border border-[var(--border)] rounded-[4px] text-[12px]">
          <button
            type="button"
            onClick={() => setShowContext((s) => !s)}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-muted hover:text-[var(--ink)] cursor-pointer"
          >
            <span>Grounded data ({lastContextLabel || scopeLabel})</span>
            {showContext ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          {showContext && (
            <pre className="max-h-44 overflow-auto border-t border-[var(--border)] p-2.5 text-[11px] tabular-nums text-muted">
              {JSON.stringify(lastContextSummary, null, 2)}
            </pre>
          )}
        </div>
      )}

      <div className={`space-y-1.5 ${compact ? 'pt-2 border-t border-[var(--border)]' : ''}`}>
        <div className="flex gap-2">
          <textarea
            rows={2}
            value={input}
            maxLength={1500}
            disabled={!isConfigured || analyzeMutation.isPending}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage(input);
              }
            }}
            placeholder={isConfigured ? `Ask about ${scopeLabel}…` : 'Configure GROQ_KEY_1 in .env'}
            className="terminal-input flex-1 px-2.5 py-1.5 text-[13px] resize-none"
          />
          <button
            type="button"
            disabled={!isConfigured || analyzeMutation.isPending || !input.trim()}
            onClick={() => sendMessage(input)}
            className="terminal-btn-primary min-w-[76px] inline-flex items-center justify-center gap-1.5 px-3 text-[13px] cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            Ask
          </button>
        </div>
        <div className="text-[11px] text-muted flex items-center justify-between gap-2">
          <span>{disclaimer}</span>
        </div>
      </div>
    </div>
  );
}
