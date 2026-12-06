import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronUp,
  KeyRound,
  RotateCcw,
  Send,
  Sparkles,
} from 'lucide-react';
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
    {
      label: 'Trend & momentum',
      prompt: 'Summarize the price trend, technical momentum, and key risk caveats for this stock.',
    },
    {
      label: 'MA & RSI alignment',
      prompt: 'Evaluate SMA 20/50/200 alignment, Bollinger Bands, RSI-14, and MACD signals.',
    },
    {
      label: 'Peer comparison',
      prompt: 'How does this stock compare against its top sector peers on return, P/E, and dividend yield?',
    },
    {
      label: 'Volatility & drawdown',
      prompt: 'Assess realized volatility, max drawdown, 52-week position, and any flagged anomaly bars.',
    },
  ],
  sector: [
    {
      label: 'Sector rotation & breadth',
      prompt: 'Summarize sector momentum, SMA-50/200 breadth, and top leaders vs laggards.',
    },
    {
      label: 'Valuation dispersion',
      prompt: 'Compare return dispersion, P/E multiples, and dividend yields across constituents.',
    },
    {
      label: 'Risk & concentration',
      prompt: 'Highlight market-cap concentration and notable outliers in this sector view.',
    },
  ],
  compare: [
    {
      label: 'Rank risk & return',
      prompt: 'Rank the compared entities by return, annualized volatility, and maximum drawdown.',
    },
    {
      label: 'Spot divergences',
      prompt: 'Highlight relative strength divergences and key trade-offs across the compared names.',
    },
  ],
  market: [
    {
      label: 'Market breadth & leadership',
      prompt: 'Summarize overall PSX breadth, cap-weighted vs equal-weighted divergence, and sector leadership.',
    },
    {
      label: 'Gainers vs decliners',
      prompt: 'Analyze today/period sector rotation and standout gainers vs decliners.',
    },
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

    const userTurn: ChatTurn = { role: 'user', content: trimmed };
    const nextConversation = [...messages, userTurn];
    setMessages(nextConversation);
    setInput('');
    analyzeMutation.mutate(nextConversation);
  };

  const scopeBadge = formatScopeLabel(scope, range, symbol, sector, entities);
  const presets = PROMPT_PRESETS[scope];
  const isConfigured = statusQuery.data?.configured ?? true;
  const models = statusQuery.data?.models ?? [];

  return (
    <div className={`flex flex-col ${compact ? 'h-full' : 'space-y-4'}`}>
      {/* Top Status & Controls Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 ${
          compact ? 'pb-3 border-b border-[rgba(165,195,205,0.12)]' : ''
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-[#48d5ad]/35 bg-[#48d5ad]/12 px-2 py-0.5 text-[11px] font-medium text-[#66e5c0]">
            <Sparkles className="w-3 h-3" />
            {scopeBadge}
          </span>
          {statusQuery.data && (
            <span className="inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.14)] bg-[#09141c] px-2 py-0.5 text-[11px] text-[#8ca3ae]">
              <KeyRound className="w-3 h-3 text-[#48d5ad]" />
              {statusQuery.data.configured
                ? `${statusQuery.data.key_count} Groq key${statusQuery.data.key_count === 1 ? '' : 's'} rotating`
                : 'No Groq key'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {models.length > 0 && (
            <select
              value={selectedModel || models[0]}
              onChange={(e) => setSelectedModel(e.target.value)}
              title="Select Groq model"
              className="h-7 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2 text-[11px] text-[#dce8ed] focus:outline-none focus:border-[#48d5ad]/50"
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
              title="Reset conversation"
              className="h-7 inline-flex items-center gap-1 rounded-md border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-2 text-[11px] text-[#9cb1bb] hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              New chat
            </button>
          )}
        </div>
      </div>

      {/* Unconfigured warning */}
      {statusQuery.data && !isConfigured && (
        <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-4 text-xs text-amber-100 space-y-1.5 my-3">
          <div className="flex items-center gap-2 font-semibold text-amber-200">
            <AlertTriangle className="w-4 h-4" />
            Groq API key not detected
          </div>
          <p className="text-amber-100/85 leading-relaxed">
            Add <code className="px-1 py-0.5 rounded bg-black/30 font-mono-num">GROQ_KEY_1=...</code> (and optional{' '}
            <code className="px-1 py-0.5 rounded bg-black/30 font-mono-num">GROQ_KEY_2</code>,{' '}
            <code className="px-1 py-0.5 rounded bg-black/30 font-mono-num">GROQ_KEY_3</code>) to your{' '}
            <code className="px-1 py-0.5 rounded bg-black/30 font-mono-num">.env</code> file in the project root, then
            restart the backend server.
          </p>
        </div>
      )}

      {/* Conversation History / Empty State */}
      <div
        className={`flex-1 overflow-y-auto space-y-3 ${
          compact ? 'py-3 min-h-[240px]' : 'max-h-[460px] min-h-[160px] pr-1'
        }`}
      >
        {messages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[rgba(165,195,205,0.18)] bg-[#09141c]/70 p-4 space-y-3">
            <div className="flex items-start gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-[#48d5ad]/15 border border-[#48d5ad]/30 flex items-center justify-center text-[#58dfb7] shrink-0">
                <Bot className="w-4 h-4" />
              </div>
              <div className="text-xs text-[#9cb1bb] leading-relaxed">
                <span className="text-[#eef5f7] font-medium block mb-0.5">
                  On-demand quantitative analysis
                </span>
                Runs only when you send a prompt. Automatically grounds replies in your local PSX snapshot, OHLCV
                technicals, sector breadth, and peer metrics for <strong className="text-[#dce8ed]">{scopeBadge}</strong>.
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {presets.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={!isConfigured || analyzeMutation.isPending}
                  onClick={() => sendMessage(preset.prompt)}
                  className="rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#0f1f29] px-2.5 py-1.5 text-[11px] text-[#c7d7de] hover:text-white hover:border-[#48d5ad]/45 hover:bg-[#142936] disabled:opacity-45 transition cursor-pointer text-left"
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
              className={`rounded-xl px-3.5 py-3 text-xs leading-relaxed ${
                msg.role === 'user'
                  ? 'ml-6 sm:ml-12 bg-[#142a38] border border-[#48d5ad]/25 text-[#eef5f7]'
                  : 'bg-[#09141c] border border-[rgba(165,195,205,0.16)] text-[#dce8ed]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5 text-[10px] uppercase tracking-wider text-[#78909c]">
                <span className="font-semibold text-[#8ca3ae]">
                  {msg.role === 'user' ? 'You' : 'PSX AI Analyst'}
                </span>
                {msg.model && (
                  <span className="font-mono-num text-[#78909c]">
                    {msg.model}
                    {msg.totalTokens ? ` · ${msg.totalTokens} tok` : ''}
                  </span>
                )}
              </div>

              {msg.role === 'user' ? (
                <p className="whitespace-pre-wrap">{msg.content}</p>
              ) : (
                <div className="ai-markdown space-y-2">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      h1: ({ children }) => (
                        <h3 className="text-sm font-semibold text-[#eef5f7] mt-2 first:mt-0">{children}</h3>
                      ),
                      h2: ({ children }) => (
                        <h4 className="text-xs font-semibold text-[#66e5c0] mt-2.5 first:mt-0">{children}</h4>
                      ),
                      h3: ({ children }) => (
                        <h5 className="text-xs font-semibold text-[#eef5f7] mt-2 first:mt-0">{children}</h5>
                      ),
                      p: ({ children }) => <p className="text-xs leading-relaxed text-[#dce8ed]">{children}</p>,
                      ul: ({ children }) => <ul className="list-disc pl-4 space-y-1 text-[#dce8ed]">{children}</ul>,
                      ol: ({ children }) => <ol className="list-decimal pl-4 space-y-1 text-[#dce8ed]">{children}</ol>,
                      li: ({ children }) => <li className="leading-relaxed">{children}</li>,
                      strong: ({ children }) => <strong className="font-semibold text-[#eef5f7]">{children}</strong>,
                      code: ({ children }) => (
                        <code className="rounded bg-[#132531] px-1 py-0.5 text-[11px] font-mono-num text-[#7de5c7]">
                          {children}
                        </code>
                      ),
                      table: ({ children }) => (
                        <div className="overflow-x-auto my-2 rounded-lg border border-[rgba(165,195,205,0.16)]">
                          <table className="w-full text-[11px] text-left border-collapse">{children}</table>
                        </div>
                      ),
                      thead: ({ children }) => (
                        <thead className="bg-[#0e1f2a] text-[#9cb1bb] border-b border-[rgba(165,195,205,0.14)]">
                          {children}
                        </thead>
                      ),
                      th: ({ children }) => <th className="px-2.5 py-1.5 font-semibold">{children}</th>,
                      td: ({ children }) => (
                        <td className="px-2.5 py-1.5 border-t border-[rgba(165,195,205,0.08)] font-mono-num">
                          {children}
                        </td>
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
          <div className="rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#09141c] px-3.5 py-3 text-xs text-[#8ca3ae] flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#48d5ad] animate-ping" />
            Analyzing {scopeBadge} via Groq…
          </div>
        )}

        {analyzeMutation.isError && (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {analyzeMutation.error instanceof Error ? analyzeMutation.error.message : 'AI analysis failed.'}
            </span>
          </div>
        )}

        <div ref={listEndRef} />
      </div>

      {/* Collapsible Context Inspector */}
      {lastContextSummary && (
        <div className="rounded-lg border border-[rgba(165,195,205,0.14)] bg-[#081219] text-[11px]">
          <button
            type="button"
            onClick={() => setShowContext((s) => !s)}
            className="w-full flex items-center justify-between px-3 py-1.5 text-[#8ca3ae] hover:text-white cursor-pointer"
          >
            <span>Grounded data sent ({lastContextLabel || scopeBadge})</span>
            {showContext ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          {showContext && (
            <pre className="max-h-48 overflow-auto border-t border-[rgba(165,195,205,0.1)] p-3 text-[10px] font-mono-num text-[#9cb1bb]">
              {JSON.stringify(lastContextSummary, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* Quick follow-up chips when chat already has messages */}
      {messages.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {presets.slice(0, 3).map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={!isConfigured || analyzeMutation.isPending}
              onClick={() => sendMessage(preset.prompt)}
              className="rounded-md border border-[rgba(165,195,205,0.14)] bg-[#09141c] px-2 py-1 text-[10px] text-[#9cb1bb] hover:text-white hover:border-[#48d5ad]/40 disabled:opacity-45 cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>
      )}

      {/* Input Composer */}
      <div className={`space-y-1.5 ${compact ? 'pt-2 border-t border-[rgba(165,195,205,0.12)]' : ''}`}>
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
            placeholder={
              isConfigured
                ? `Ask about ${scopeBadge}… (Enter to send, Shift+Enter for newline)`
                : 'Configure GROQ_KEY_1 in .env to enable AI analysis'
            }
            className="flex-1 rounded-lg border border-[rgba(165,195,205,0.18)] bg-[#09141c] px-3 py-2 text-xs text-[#eef5f7] placeholder:text-[#637b86] focus:outline-none focus:border-[#48d5ad]/60 disabled:opacity-50 resize-none"
          />
          <button
            type="button"
            disabled={!isConfigured || analyzeMutation.isPending || !input.trim()}
            onClick={() => sendMessage(input)}
            className="h-auto min-w-[92px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#48d5ad] px-3.5 text-xs font-semibold text-[#061318] hover:bg-[#5ee2bc] disabled:opacity-45 transition cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {analyzeMutation.isPending ? 'Thinking' : 'Ask'}
          </button>
        </div>
        <div className="text-[10px] text-[#78909c] flex items-center justify-between gap-2">
          <span>{disclaimer}</span>
          <span>Only calls Groq when you send</span>
        </div>
      </div>
    </div>
  );
}
