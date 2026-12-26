import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  DatabaseBackup,
  FileSpreadsheet,
  Flag,
  Globe,
  RefreshCw,
  Scale,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { fmtNumber, fmtPercent, pctColorClass } from '../utils/format';

type OpsTab =
  | 'backups'
  | 'corp_actions'
  | 'tax'
  | 'reconcile'
  | 'fundamentals'
  | 'red_flags'
  | 'backtest'
  | 'alerts'
  | 'thesis'
  | 'context';

async function jfetch<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
  return data as T;
}

const cardCls = 'rounded-xl border border-[rgba(165,195,205,0.14)] bg-[#0c1821]/90 p-4 space-y-3';
const inputCls = 'h-8 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#0f1f2a] px-2.5 text-xs text-[#eef5f7]';
const btnPrimary = 'h-8 inline-flex items-center gap-1.5 rounded-lg bg-[#48d5ad] px-3 text-xs font-semibold text-[#061318] hover:bg-[#5ee2bc] disabled:opacity-40 cursor-pointer';
const btnSubtle = 'h-8 inline-flex items-center gap-1.5 rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#10202b] px-2.5 text-xs text-[#dce8ed] hover:text-white disabled:opacity-40 cursor-pointer';

export function OpsPage() {
  const [tab, setTab] = useState<OpsTab>('backups');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [portfolios, setPortfolios] = useState<any[]>([]);
  const [portfolioId, setPortfolioId] = useState<number>(1);
  const [symbol, setSymbol] = useState('POL');
  const [filer, setFiler] = useState(true);

  // Backups
  const [backups, setBackups] = useState<any>(null);
  // Phase 1
  const [corpActions, setCorpActions] = useState<any[]>([]);
  const [caApps, setCaApps] = useState<any[]>([]);
  const [caForm, setCaForm] = useState({ symbol: 'POL', action_type: 'DIVIDEND', ex_date: '2027-03-05', dividend_per_share: '27.5', ratio_from: '1', ratio_to: '1', ratio_pct: '10', subscription_price: '0', source: 'manual', source_url: '' });
  const [taxReport, setTaxReport] = useState<any>(null);
  const [recon, setRecon] = useState<any>(null);
  const [csvText, setCsvText] = useState('Date,Symbol,Type,Qty,Rate,Commission,Tax,Net\n');
  const [csvSource, setCsvSource] = useState<'broker_csv' | 'cdc_csv'>('broker_csv');
  // Phase 2
  const [fundamentals, setFundamentals] = useState<any>(null);
  const [finForm, setFinForm] = useState({ symbol: 'POL', period: 'FY26', period_type: 'annual', period_end_date: '2026-06-30', published_date: '2026-09-01', sales: '', gross_profit: '', net_profit: '', eps: '', operating_cash_flow: '', total_debt: '', equity: '', shares_outstanding: '', dividend_per_share: '', source: 'manual', source_url: '' });
  const [flagRules, setFlagRules] = useState<any[]>([]);
  const [flagResult, setFlagResult] = useState<any>(null);
  const [backtests, setBacktests] = useState<any[]>([]);
  const [btLoading, setBtLoading] = useState(false);
  // Phase 3
  const [announcements, setAnnouncements] = useState<any[]>([]);
  const [annForm, setAnnForm] = useState({ symbol: 'POL', title: '', published_date: '2026-12-26', source_url: '', source: 'manual' });
  const [watchlist, setWatchlist] = useState<any[]>([]);
  const [watchSym, setWatchSym] = useState('');
  const [alertRules, setAlertRules] = useState<any[]>([]);
  const [alertEvents, setAlertEvents] = useState<any[]>([]);
  const [alertForm, setAlertForm] = useState({ rule_type: 'stop_loss', symbol: 'POL', threshold: '650', channel: 'log' });
  const [riskSettings, setRiskSettings] = useState<any>(null);
  const [theses, setTheses] = useState<any[]>([]);
  const [thesisForm, setThesisForm] = useState({ symbol: 'POL', reason: '', target_price: '', stop_loss_price: '', invalidation_condition: '', review_date: '' });
  // Phase 4
  const [valuation, setValuation] = useState<any>(null);
  const [macro, setMacro] = useState<any>(null);
  const [macroForm, setMacroForm] = useState({ series_key: 'policy_rate', period_date: '2026-12-14', value: '12.0', source: 'SBP', source_url: 'https://www.sbp.org.pk/' });
  const [divCal, setDivCal] = useState<any>(null);

  const notify = (kind: 'ok' | 'err', text: string) => setMsg({ kind, text });

  const loadPortfolios = async () => {
    try {
      const data = await jfetch('/api/portfolios');
      setPortfolios(data.portfolios || []);
      if (data.portfolios?.length && !data.portfolios.some((p: any) => p.id === portfolioId)) {
        setPortfolioId(data.portfolios[0].id);
      }
    } catch { /* ignore */ }
  };

  useEffect(() => {
    void loadPortfolios();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadTab = async (t: OpsTab) => {
    try {
      if (t === 'backups') setBackups(await jfetch('/api/backups'));
      if (t === 'corp_actions') {
        const [a, apps] = await Promise.all([jfetch('/api/corporate-actions'), jfetch('/api/corporate-actions/applications')]);
        setCorpActions(a.actions || []);
        setCaApps(apps.applications || []);
      }
      if (t === 'tax') setTaxReport(await jfetch(`/api/portfolios/${portfolioId}/tax-report?filer=${filer}`));
      if (t === 'reconcile') setRecon(await jfetch(`/api/portfolios/${portfolioId}/reconcile`));
      if (t === 'fundamentals') setFundamentals(await jfetch(`/api/fundamentals/${encodeURIComponent(symbol)}`));
      if (t === 'red_flags') {
        const [r, ev] = await Promise.all([jfetch('/api/red-flags/rules'), jfetch(`/api/red-flags/${encodeURIComponent(symbol)}`)]);
        setFlagRules(r.rules || []);
        setFlagResult(ev);
      }
      if (t === 'alerts') {
        const [a, r, e, w, rs] = await Promise.all([
          jfetch('/api/announcements'),
          jfetch('/api/alerts/rules'),
          jfetch('/api/alerts/events'),
          jfetch('/api/watchlist'),
          jfetch('/api/risk/settings'),
        ]);
        setAnnouncements(a.announcements || []);
        setAlertRules(r.rules || []);
        setAlertEvents(e.events || []);
        setWatchlist(w.items || []);
        setRiskSettings(rs);
      }
      if (t === 'thesis') setTheses((await jfetch('/api/theses')).theses || []);
      if (t === 'context') {
        const [v, m, d] = await Promise.all([
          jfetch(`/api/valuation/${encodeURIComponent(symbol)}`),
          jfetch('/api/macro'),
          jfetch(`/api/dividend-calendar?portfolio_id=${portfolioId}&filer=${filer}`),
        ]);
        setValuation(v);
        setMacro(m);
        setDivCal(d);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to load data');
    }
  };

  useEffect(() => {
    void loadTab(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, portfolioId, filer]);

  const TABS: Array<[OpsTab, string, any]> = [
    ['backups', 'Backups', DatabaseBackup],
    ['corp_actions', 'Corp Actions', Scale],
    ['tax', 'Tax Lots (FBR/NCCPL)', FileSpreadsheet],
    ['reconcile', 'Reconcile', CheckCircle2],
    ['fundamentals', 'Fundamentals', BookOpen],
    ['red_flags', 'Red Flags', Flag],
    ['backtest', 'Backtest', RefreshCw],
    ['alerts', 'Alerts & Filings', Bell],
    ['thesis', 'Thesis Journal', ShieldAlert],
    ['context', 'Valuation & Macro', Globe],
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#48d5ad]/15 border border-[#48d5ad]/30 flex items-center justify-center text-[#58dfb7]">
            <Wrench className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[#eef5f7]">Ops, Tax, Fundamentals &amp; Monitoring</h1>
            <p className="text-xs text-[#8ca3ae]">Encrypted backups, corporate actions, NCCPL FIFO tax lots, reconciliation, red flags, backtests, alerts, thesis, and macro context</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select value={portfolioId} onChange={(e) => setPortfolioId(Number(e.target.value))} className={inputCls}>
            {portfolios.map((p) => (
              <option key={p.id} value={p.id}>[{p.mode.toUpperCase()}] {p.name}</option>
            ))}
          </select>
          <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} className={`${inputCls} w-24 font-mono-num uppercase`} placeholder="TICKER" />
          <label className="inline-flex items-center gap-1.5 text-[#c7d7de]">
            <input type="checkbox" checked={filer} onChange={(e) => setFiler(e.target.checked)} />
            ATL Filer
          </label>
        </div>
      </div>

      {msg && (
        <div className={`rounded-xl border px-4 py-2 text-xs flex justify-between ${msg.kind === 'ok' ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200' : 'border-rose-400/35 bg-rose-500/12 text-rose-200'}`}>
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)} className="cursor-pointer opacity-75">✕</button>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {TABS.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`h-8 inline-flex items-center gap-1.5 rounded-lg px-3 text-xs font-medium border cursor-pointer transition ${
              tab === id
                ? 'border-[#48d5ad]/45 bg-[#48d5ad]/15 text-[#66e5c0]'
                : 'border-[rgba(165,195,205,0.14)] bg-[#0c1821] text-[#9cb1bb] hover:text-white'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* BACKUPS */}
      {tab === 'backups' && (
        <div className={cardCls}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#eef5f7]">Encrypted SQLite Backups</h2>
              <p className="text-xs text-[#8ca3ae]">AES-256-CBC + PBKDF2-SHA256 using SQLite online backup API. Set <code>PSX_BACKUP_PASSPHRASE</code> in <code>.env</code>.</p>
            </div>
            <button
              type="button"
              className={btnPrimary}
              onClick={async () => {
                try {
                  const res = await jfetch('/api/backups/run', { method: 'POST' });
                  notify('ok', `Created encrypted backup ${res.backup.filename}`);
                  await loadTab('backups');
                } catch (e) { notify('err', e instanceof Error ? e.message : 'Backup failed'); }
              }}
            >
              Run Encrypted Backup
            </button>
          </div>
          {backups && (
            <div className="text-xs space-y-2">
              <div className="flex flex-wrap gap-4 text-[#b8cbd3]">
                <span>Dir: <code className="font-mono-num">{backups.backup_dir}</code></span>
                <span>Passphrase: <strong className={backups.passphrase_configured ? 'text-[#48d5ad]' : 'text-amber-300'}>{backups.passphrase_configured ? 'configured' : 'not set in .env'}</strong></span>
                <span>Secondary copy: <code className="font-mono-num">{backups.secondary_dir || 'not configured'}</code></span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead><tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase text-[#78909c]"><th className="text-left py-2">File</th><th className="text-left py-2">Created</th><th className="text-right py-2">Size</th><th className="text-left py-2">Tables</th></tr></thead>
                  <tbody>
                    {(backups.backups || []).length === 0 ? <tr><td colSpan={4} className="py-4 text-center text-[#78909c]">No encrypted backups yet.</td></tr> : backups.backups.map((b: any) => (
                      <tr key={b.filename} className="border-b border-[rgba(165,195,205,0.08)]">
                        <td className="py-2 font-mono-num text-[#eef5f7]">{b.filename}</td>
                        <td className="py-2 font-mono-num text-[#9cb1bb]">{b.created_at}</td>
                        <td className="py-2 text-right font-mono-num">{fmtNumber((b.encrypted_size_bytes || 0) / 1024 / 1024, 2)} MB</td>
                        <td className="py-2 text-[#9cb1bb]">{Object.keys(b.table_counts || {}).length} tables</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* CORPORATE ACTIONS */}
      {tab === 'corp_actions' && (
        <div className="space-y-4">
          <div className={cardCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#eef5f7]">Corporate Actions (Splits, Bonus, Rights, Dividends, Book Closures)</h2>
              <button type="button" className={btnSubtle} onClick={async () => {
                try {
                  const res = await jfetch('/api/corporate-actions/detect', { method: 'POST' });
                  notify('ok', `Detected ${res.detected_count} potential raw price jumps for review (nothing auto-applied).`);
                  await loadTab('corp_actions');
                } catch (e) { notify('err', e instanceof Error ? e.message : 'Detect failed'); }
              }}>
                Scan Price Jumps
              </button>
            </div>
            <form className="grid grid-cols-2 sm:grid-cols-6 gap-2" onSubmit={async (e) => {
              e.preventDefault();
              try {
                await jfetch('/api/corporate-actions', {
                  method: 'POST',
                  body: JSON.stringify({
                    symbol: caForm.symbol, action_type: caForm.action_type, ex_date: caForm.ex_date,
                    ratio_from: Number(caForm.ratio_from) || 1, ratio_to: Number(caForm.ratio_to) || 1,
                    ratio_pct: caForm.action_type === 'BONUS' || caForm.action_type === 'RIGHTS' ? Number(caForm.ratio_pct) : null,
                    subscription_price: caForm.action_type === 'RIGHTS' ? Number(caForm.subscription_price) : null,
                    dividend_per_share: caForm.action_type === 'DIVIDEND' ? Number(caForm.dividend_per_share) : null,
                    source: caForm.source, source_url: caForm.source_url, status: 'approved',
                  }),
                });
                notify('ok', 'Corporate action saved.');
                await loadTab('corp_actions');
              } catch (err) { notify('err', err instanceof Error ? err.message : 'Failed'); }
            }}>
              <input value={caForm.symbol} onChange={(e) => setCaForm({ ...caForm, symbol: e.target.value.toUpperCase() })} placeholder="Symbol" className={inputCls} />
              <select value={caForm.action_type} onChange={(e) => setCaForm({ ...caForm, action_type: e.target.value })} className={inputCls}>
                {['DIVIDEND', 'SPLIT', 'BONUS', 'RIGHTS', 'BOOK_CLOSURE'].map((k) => <option key={k}>{k}</option>)}
              </select>
              <input type="date" value={caForm.ex_date} onChange={(e) => setCaForm({ ...caForm, ex_date: e.target.value })} className={inputCls} />
              {caForm.action_type === 'DIVIDEND' && <input value={caForm.dividend_per_share} onChange={(e) => setCaForm({ ...caForm, dividend_per_share: e.target.value })} placeholder="DPS (PKR)" className={inputCls} />}
              {caForm.action_type === 'SPLIT' && <>
                <input value={caForm.ratio_from} onChange={(e) => setCaForm({ ...caForm, ratio_from: e.target.value })} placeholder="From (old)" className={inputCls} />
                <input value={caForm.ratio_to} onChange={(e) => setCaForm({ ...caForm, ratio_to: e.target.value })} placeholder="To (new)" className={inputCls} />
              </>}
              {(caForm.action_type === 'BONUS' || caForm.action_type === 'RIGHTS') && <input value={caForm.ratio_pct} onChange={(e) => setCaForm({ ...caForm, ratio_pct: e.target.value })} placeholder="Ratio %" className={inputCls} />}
              {caForm.action_type === 'RIGHTS' && <input value={caForm.subscription_price} onChange={(e) => setCaForm({ ...caForm, subscription_price: e.target.value })} placeholder="Sub price" className={inputCls} />}
              <button type="submit" className={btnPrimary}>Add Action</button>
            </form>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase text-[#78909c]"><th className="text-left py-2">Ex-Date</th><th className="text-left py-2">Symbol</th><th className="text-left py-2">Type</th><th className="text-left py-2">Status</th><th className="text-left py-2">Source</th><th className="text-right py-2">Actions</th></tr></thead>
                <tbody>
                  {corpActions.length === 0 ? <tr><td colSpan={6} className="py-4 text-center text-[#78909c]">No corporate actions logged yet.</td></tr> : corpActions.map((ca) => (
                    <tr key={ca.id} className="border-b border-[rgba(165,195,205,0.08)]">
                      <td className="py-2 font-mono-num">{ca.ex_date}</td>
                      <td className="py-2 font-bold text-[#eef5f7]">{ca.symbol}</td>
                      <td className="py-2">{ca.action_type}</td>
                      <td className="py-2">{ca.status}</td>
                      <td className="py-2 text-[#8ca3ae]">{ca.source}</td>
                      <td className="py-2 text-right space-x-1">
                        {ca.status === 'detected' && <button type="button" className={btnSubtle} onClick={async () => { await jfetch(`/api/corporate-actions/${ca.id}/status?status=approved`, { method: 'PATCH' }); await loadTab('corp_actions'); }}>Approve</button>}
                        {(ca.status === 'approved' || ca.status === 'applied') && <button type="button" className={btnPrimary} onClick={async () => {
                          try { await jfetch(`/api/corporate-actions/${ca.id}/apply`, { method: 'POST', body: JSON.stringify({ portfolio_id: portfolioId, subscribed: false }) }); notify('ok', 'Applied with audit trail.'); await loadTab('corp_actions'); }
                          catch (e) { notify('err', e instanceof Error ? e.message : 'Apply failed'); }
                        }}>Apply to Book</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {caApps.length > 0 && (
            <div className={cardCls}>
              <h3 className="text-xs font-semibold text-[#eef5f7]">Audit Trail &amp; Undo</h3>
              {caApps.map((a) => (
                <div key={a.id} className="flex items-center justify-between text-xs border-b border-[rgba(165,195,205,0.08)] py-1.5">
                  <span>{a.symbol} {a.action_type} ({a.ex_date}) — {a.reverted_at ? `reverted ${a.reverted_at}` : `applied ${a.applied_at}`}</span>
                  {!a.reverted_at && <button type="button" className={btnSubtle} onClick={async () => { await jfetch(`/api/corporate-actions/applications/${a.id}/undo`, { method: 'POST' }); notify('ok', 'Reverted.'); await loadTab('corp_actions'); }}>Undo</button>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAX LOTS */}
      {tab === 'tax' && taxReport && (
        <div className="space-y-4">
          <div className={cardCls}>
            <h2 className="text-sm font-semibold text-[#eef5f7]">FBR / NCCPL Capital Gains Tax Report ({filer ? 'ATL Filer' : 'Non-Filer'})</h2>
            <p className="text-[11px] text-[#8ca3ae]">{taxReport.config?.source_citation}</p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase text-[#78909c]"><th className="text-left py-2">Tax Year</th><th className="text-right py-2">Gains</th><th className="text-right py-2">Losses</th><th className="text-right py-2">Prior Loss Used</th><th className="text-right py-2">Taxable (IRIS)</th><th className="text-right py-2">Est. CGT</th><th className="text-right py-2">Logged CGT</th><th className="text-right py-2">CF Balance</th></tr></thead>
                <tbody>
                  {(taxReport.yearly_summary || []).length === 0 ? <tr><td colSpan={8} className="py-4 text-center text-[#78909c]">No disposals or dividends in this book yet.</td></tr> : taxReport.yearly_summary.map((y: any) => (
                    <tr key={y.tax_year} className="border-b border-[rgba(165,195,205,0.08)] font-mono-num">
                      <td className="py-2 font-bold">{y.tax_year}</td>
                      <td className="py-2 text-right text-[#48d5ad]">{fmtNumber(y.gross_gains)}</td>
                      <td className="py-2 text-right text-[#ff7875]">{fmtNumber(y.gross_losses)}</td>
                      <td className="py-2 text-right">{fmtNumber(y.prior_loss_applied)}</td>
                      <td className="py-2 text-right font-semibold">{fmtNumber(y.taxable_gain_iris)}</td>
                      <td className="py-2 text-right text-amber-200">{fmtNumber(y.estimated_cgt)}</td>
                      <td className="py-2 text-right">{fmtNumber(y.logged_cgt)}</td>
                      <td className="py-2 text-right text-sky-300">{fmtNumber(y.carry_forward_balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className={cardCls}>
            <h3 className="text-xs font-semibold text-[#eef5f7]">Open FIFO Tax Lots ({(taxReport.open_lots || []).length})</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase text-[#78909c]"><th className="text-left py-1.5">Symbol</th><th className="text-left py-1.5">Acquired</th><th className="text-left py-1.5">Tax Year</th><th className="text-right py-1.5">Qty</th><th className="text-right py-1.5">Unit Cost</th><th className="text-right py-1.5">Basis</th></tr></thead>
                <tbody>
                  {(taxReport.open_lots || []).map((l: any, i: number) => (
                    <tr key={i} className="border-b border-[rgba(165,195,205,0.08)] font-mono-num">
                      <td className="py-1.5 font-bold">{l.symbol}</td>
                      <td className="py-1.5">{l.acq_date}</td>
                      <td className="py-1.5">{l.tax_year_acquired}</td>
                      <td className="py-1.5 text-right">{l.quantity}</td>
                      <td className="py-1.5 text-right">{fmtNumber(l.unit_cost)}</td>
                      <td className="py-1.5 text-right">{fmtNumber(l.cost_basis)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* RECONCILIATION */}
      {tab === 'reconcile' && (
        <div className={cardCls}>
          <h2 className="text-sm font-semibold text-[#eef5f7]">Broker / CDC Statement Reconciliation</h2>
          <p className="text-xs text-[#8ca3ae]">Paste CSV exported from your broker or CDC. Re-importing identical files or overlapping rows never duplicates records.</p>
          <div className="flex gap-2 items-center">
            <select value={csvSource} onChange={(e) => setCsvSource(e.target.value as any)} className={inputCls}>
              <option value="broker_csv">Broker Statement CSV</option>
              <option value="cdc_csv">CDC Holding Statement CSV</option>
            </select>
            <button type="button" className={btnPrimary} onClick={async () => {
              try {
                const res = await jfetch(`/api/portfolios/${portfolioId}/reconcile/import`, { method: 'POST', body: JSON.stringify({ source_type: csvSource, filename: `${csvSource}-${Date.now()}.csv`, csv_text: csvText }) });
                notify('ok', `Inserted ${res.import_result.inserted_rows}, skipped ${res.import_result.skipped_duplicates} duplicate(s).`);
                setRecon(res.reconciliation);
              } catch (e) { notify('err', e instanceof Error ? e.message : 'Import failed'); }
            }}>Import &amp; Reconcile</button>
          </div>
          <textarea rows={4} value={csvText} onChange={(e) => setCsvText(e.target.value)} className="w-full rounded-lg border border-[rgba(165,195,205,0.2)] bg-[#08131b] p-2.5 text-xs font-mono-num text-[#eef5f7]" />
          {recon && (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap gap-4 font-mono-num">
                <span>Rows: <strong>{recon.statement_row_count}</strong></span>
                <span>Status: <strong className={recon.reconciled ? 'text-[#48d5ad]' : 'text-amber-300'}>{recon.reconciled ? 'RECONCILED' : 'MISMATCH / EMPTY'}</strong></span>
                <span>Fees diff: <span className={pctColorClass(recon.totals?.fees_diff)}>{fmtNumber(recon.totals?.fees_diff)}</span></span>
                <span>Div diff: <span className={pctColorClass(recon.totals?.dividend_diff)}>{fmtNumber(recon.totals?.dividend_diff)}</span></span>
                <span>Cash diff: <span className={pctColorClass(recon.totals?.cash_flow_diff)}>{fmtNumber(recon.totals?.cash_flow_diff)}</span></span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead><tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase text-[#78909c]"><th className="text-left py-1.5">Symbol</th><th className="text-right py-1.5">Book Qty</th><th className="text-right py-1.5">Stmt Qty</th><th className="text-right py-1.5">Diff</th></tr></thead>
                  <tbody>
                    {(recon.share_comparison || []).map((r: any) => (
                      <tr key={r.symbol} className="border-b border-[rgba(165,195,205,0.08)] font-mono-num">
                        <td className="py-1.5 font-bold">{r.symbol}</td>
                        <td className="py-1.5 text-right">{r.book_qty}</td>
                        <td className="py-1.5 text-right">{r.statement_qty}</td>
                        <td className={`py-1.5 text-right ${r.matched ? 'text-[#48d5ad]' : 'text-[#ff7875]'}`}>{r.diff}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* FUNDAMENTALS */}
      {tab === 'fundamentals' && (
        <div className={cardCls}>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#eef5f7]">Versioned Fundamentals &amp; Manual Entry ({symbol})</h2>
            <button type="button" className={btnSubtle} onClick={() => void loadTab('fundamentals')}>Load {symbol}</button>
          </div>
          <p className="text-xs text-[#8ca3ae]">Note: <code>psxdata.fundamentals()</code> currently returns empty on PSX public endpoints, so filings are entered manually or imported via CSV. Restatements are saved as new versions; missing fields stay <code>—</code> (never zero).</p>
          <form className="grid grid-cols-2 sm:grid-cols-5 gap-2" onSubmit={async (e) => {
            e.preventDefault();
            const n = (v: string) => (v.trim() === '' ? null : Number(v));
            try {
              await jfetch('/api/fundamentals', {
                method: 'POST',
                body: JSON.stringify({
                  symbol: finForm.symbol, period: finForm.period, period_type: finForm.period_type,
                  period_end_date: finForm.period_end_date, published_date: finForm.published_date,
                  sales: n(finForm.sales), gross_profit: n(finForm.gross_profit), net_profit: n(finForm.net_profit),
                  eps: n(finForm.eps), operating_cash_flow: n(finForm.operating_cash_flow),
                  total_debt: n(finForm.total_debt), equity: n(finForm.equity),
                  shares_outstanding: n(finForm.shares_outstanding), dividend_per_share: n(finForm.dividend_per_share),
                  source: finForm.source, source_url: finForm.source_url,
                }),
              });
              notify('ok', 'Statement version saved.');
              await loadTab('fundamentals');
            } catch (err) { notify('err', err instanceof Error ? err.message : 'Save failed'); }
          }}>
            <input value={finForm.symbol} onChange={(e) => setFinForm({ ...finForm, symbol: e.target.value.toUpperCase() })} placeholder="Symbol" className={inputCls} />
            <input value={finForm.period} onChange={(e) => setFinForm({ ...finForm, period: e.target.value })} placeholder="Period (FY26)" className={inputCls} />
            <input type="date" value={finForm.period_end_date} onChange={(e) => setFinForm({ ...finForm, period_end_date: e.target.value })} className={inputCls} />
            <input type="date" value={finForm.published_date} onChange={(e) => setFinForm({ ...finForm, published_date: e.target.value })} className={inputCls} />
            <input value={finForm.net_profit} onChange={(e) => setFinForm({ ...finForm, net_profit: e.target.value })} placeholder="Net Profit" className={inputCls} />
            <input value={finForm.eps} onChange={(e) => setFinForm({ ...finForm, eps: e.target.value })} placeholder="EPS" className={inputCls} />
            <input value={finForm.operating_cash_flow} onChange={(e) => setFinForm({ ...finForm, operating_cash_flow: e.target.value })} placeholder="OCF" className={inputCls} />
            <input value={finForm.equity} onChange={(e) => setFinForm({ ...finForm, equity: e.target.value })} placeholder="Equity" className={inputCls} />
            <input value={finForm.total_debt} onChange={(e) => setFinForm({ ...finForm, total_debt: e.target.value })} placeholder="Total Debt" className={inputCls} />
            <button type="submit" className={btnPrimary}>Save Version</button>
          </form>
          {fundamentals?.has_data ? (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono-num">
              <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">ROE %</div><div>{fmtNumber(fundamentals.metrics.roe_pct)}%</div></div>
              <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">Cash Conv %</div><div>{fundamentals.is_financial_firm ? 'N/A (bank)' : fmtNumber(fundamentals.metrics.cash_conversion_pct)}</div></div>
              <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">Debt / Equity</div><div>{fundamentals.is_financial_firm ? 'N/A (bank)' : fmtNumber(fundamentals.metrics.leverage_debt_to_equity)}</div></div>
              <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">P/E · P/B</div><div>{fmtNumber(fundamentals.metrics.pe_ratio)} · {fundamentals.metrics.negative_equity ? 'Neg Eq' : fmtNumber(fundamentals.metrics.pb_ratio)}</div></div>
              <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">Versions</div><div>{fundamentals.versions_count}</div></div>
            </div>
          ) : (
            <div className="text-xs text-[#78909c]">No fundamental filings entered yet for {symbol}.</div>
          )}
        </div>
      )}

      {/* RED FLAGS */}
      {tab === 'red_flags' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className={cardCls}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#eef5f7]">Red Flag Check — {symbol}</h2>
              <button type="button" className={btnSubtle} onClick={() => void loadTab('red_flags')}>Re-check</button>
            </div>
            {flagResult && (
              <div className="space-y-2 text-xs">
                <div>Status: <strong className={flagResult.excluded ? 'text-[#ff7875]' : flagResult.flag_count ? 'text-amber-300' : 'text-[#48d5ad]'}>{flagResult.excluded ? 'EXCLUDED' : flagResult.flag_count ? `${flagResult.flag_count} WARNING(S)` : 'CLEAN'}</strong></div>
                {(flagResult.flags || []).map((f: any) => (
                  <div key={f.flag_key} className="rounded-lg border border-amber-400/30 bg-amber-500/8 p-2.5 flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                    <div><div className="font-semibold">{f.label} ({f.action})</div><div className="text-[#c7d7de]">{f.evidence}</div></div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className={cardCls}>
            <h2 className="text-sm font-semibold text-[#eef5f7]">Configurable Thresholds</h2>
            <div className="space-y-2 text-xs">
              {flagRules.map((r) => (
                <div key={r.flag_key} className="flex items-center justify-between gap-2 border-b border-[rgba(165,195,205,0.08)] pb-1.5">
                  <span className="truncate">{r.label}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono-num text-[#8ca3ae]">{r.threshold}</span>
                    <select value={r.action} onChange={async (e) => {
                      await jfetch(`/api/red-flags/rules/${r.flag_key}`, { method: 'PATCH', body: JSON.stringify({ action: e.target.value }) });
                      await loadTab('red_flags');
                    }} className={`${inputCls} h-7`}>
                      <option value="warn">warn</option>
                      <option value="exclude">exclude</option>
                      <option value="off">off</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* BACKTEST */}
      {tab === 'backtest' && (
        <div className={cardCls}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#eef5f7]">Walk-Forward Strategy Backtest (All 5 Strategies)</h2>
              <p className="text-xs text-[#8ca3ae]">Includes 0.15% brokerage/leg, 15% CGT, 5% liquidity cap, circuit-breaker locks, split-adjusted series, and 70/30 out-of-sample split.</p>
            </div>
            <button type="button" disabled={btLoading} className={btnPrimary} onClick={async () => {
              setBtLoading(true);
              try {
                const res = await jfetch('/api/backtest?strategy=all');
                setBacktests(res.strategies || []);
                notify('ok', 'Backtest completed.');
              } catch (e) { notify('err', e instanceof Error ? e.message : 'Backtest failed'); }
              finally { setBtLoading(false); }
            }}>{btLoading ? 'Running…' : 'Run All 5 Backtests'}</button>
          </div>
          {backtests.length > 0 && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono-num">
                  <thead><tr className="border-b border-[rgba(165,195,205,0.12)] text-[10px] uppercase text-[#78909c]"><th className="text-left py-2">Strategy</th><th className="text-right py-2">Full %</th><th className="text-right py-2">KSE100 %</th><th className="text-right py-2">In-Sample %</th><th className="text-right py-2">OOS %</th><th className="text-right py-2">Max DD %</th><th className="text-right py-2">Turnover %</th><th className="text-right py-2">Fees+CGT</th><th className="text-right py-2">Circuit Skips</th></tr></thead>
                  <tbody>
                    {backtests.map((b) => (
                      <tr key={b.strategy} className="border-b border-[rgba(165,195,205,0.08)]">
                        <td className="py-2 font-sans font-semibold text-[#eef5f7]">{b.strategy_label || b.strategy}</td>
                        <td className={`py-2 text-right ${pctColorClass(b.full?.return_pct)}`}>{fmtPercent(b.full?.return_pct)}</td>
                        <td className={`py-2 text-right ${pctColorClass(b.full?.kse100_return_pct)}`}>{fmtPercent(b.full?.kse100_return_pct)}</td>
                        <td className={`py-2 text-right ${pctColorClass(b.in_sample?.return_pct)}`}>{fmtPercent(b.in_sample?.return_pct)}</td>
                        <td className={`py-2 text-right ${pctColorClass(b.out_of_sample?.return_pct)}`}>{fmtPercent(b.out_of_sample?.return_pct)}</td>
                        <td className="py-2 text-right text-[#ff7875]">{fmtPercent(b.full?.max_drawdown_pct)}</td>
                        <td className="py-2 text-right">{fmtNumber(b.turnover_pct, 0)}%</td>
                        <td className="py-2 text-right text-amber-200">{fmtNumber((b.total_fees || 0) + (b.total_cgt || 0))}</td>
                        <td className="py-2 text-right">{b.circuit_breaker_skips}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-amber-200/90">{backtests[0]?.survivorship_caveat}</p>
            </>
          )}
        </div>
      )}

      {/* ALERTS & ANNOUNCEMENTS */}
      {tab === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className={cardCls}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#eef5f7]">Alerts &amp; Delivery History</h2>
              <div className="flex gap-1.5">
                <button type="button" className={btnPrimary} onClick={async () => { const r = await jfetch('/api/alerts/evaluate', { method: 'POST' }); notify('ok', `Triggered ${r.triggered_count} new alert(s).`); await loadTab('alerts'); }}>Evaluate</button>
                <button type="button" className={btnSubtle} onClick={async () => { const r = await jfetch('/api/alerts/retry', { method: 'POST' }); notify('ok', `Retried ${r.retried}, sent ${r.sent}.`); await loadTab('alerts'); }}>Retry Failed</button>
              </div>
            </div>
            <form className="grid grid-cols-2 sm:grid-cols-4 gap-2" onSubmit={async (e) => {
              e.preventDefault();
              await jfetch('/api/alerts/rules', { method: 'POST', body: JSON.stringify({ ...alertForm, threshold: Number(alertForm.threshold) || null }) });
              notify('ok', 'Alert rule added.'); await loadTab('alerts');
            }}>
              <select value={alertForm.rule_type} onChange={(e) => setAlertForm({ ...alertForm, rule_type: e.target.value })} className={inputCls}>
                {['stop_loss', 'price_below', 'price_above', 'volume_spike', 'new_filing', 'book_closure', 'stale_sync'].map((x) => <option key={x}>{x}</option>)}
              </select>
              <input value={alertForm.symbol} onChange={(e) => setAlertForm({ ...alertForm, symbol: e.target.value.toUpperCase() })} placeholder="Symbol" className={inputCls} />
              <input value={alertForm.threshold} onChange={(e) => setAlertForm({ ...alertForm, threshold: e.target.value })} placeholder="Threshold" className={inputCls} />
              <button type="submit" className={btnSubtle}>+ Add Rule</button>
            </form>
            <div className="text-xs text-[#8ca3ae]">Active rules: {alertRules.length} · Events logged: {alertEvents.length}</div>
            {riskSettings && <div className="text-[11px] text-[#9cb1bb]">Risk limits: max stock {riskSettings.max_stock_weight_pct}%, sector {riskSettings.max_sector_weight_pct}%, trade risk {riskSettings.max_risk_per_trade_pct}%, exit ≤ {riskSettings.max_days_to_exit}d.</div>}
            <div className="space-y-1 text-xs max-h-56 overflow-y-auto">
              {alertEvents.map((ev) => (
                <div key={ev.id} className="border-b border-[rgba(165,195,205,0.08)] py-1.5 flex justify-between gap-2">
                  <span>{ev.message}</span>
                  <span className="font-mono-num text-[10px] text-[#8ca3ae]">{ev.delivery_status}</span>
                </div>
              ))}
            </div>
          </div>

          <div className={cardCls}>
            <h2 className="text-sm font-semibold text-[#eef5f7]">Announcements &amp; Watchlist</h2>
            <form className="flex gap-2" onSubmit={async (e) => {
              e.preventDefault();
              if (!watchSym.trim()) return;
              await jfetch('/api/watchlist', { method: 'POST', body: JSON.stringify({ symbol: watchSym }) });
              setWatchSym(''); await loadTab('alerts');
            }}>
              <input value={watchSym} onChange={(e) => setWatchSym(e.target.value.toUpperCase())} placeholder="Add watchlist symbol…" className={`${inputCls} flex-1`} />
              <button type="submit" className={btnSubtle}>Watch</button>
            </form>
            <div className="flex flex-wrap gap-1.5">{watchlist.map((w) => <span key={w.symbol} className="rounded bg-[#132634] px-2 py-0.5 text-[11px] font-mono-num">{w.symbol}</span>)}</div>
            <form className="grid grid-cols-1 sm:grid-cols-4 gap-2" onSubmit={async (e) => {
              e.preventDefault();
              await jfetch('/api/announcements', { method: 'POST', body: JSON.stringify(annForm) });
              setAnnForm({ ...annForm, title: '', source_url: '' });
              notify('ok', 'Announcement saved & classified.'); await loadTab('alerts');
            }}>
              <input value={annForm.symbol} onChange={(e) => setAnnForm({ ...annForm, symbol: e.target.value.toUpperCase() })} placeholder="Symbol" className={inputCls} />
              <input value={annForm.title} onChange={(e) => setAnnForm({ ...annForm, title: e.target.value })} placeholder="Filing title" className={`${inputCls} sm:col-span-2`} />
              <button type="submit" className={btnPrimary}>Add Filing</button>
            </form>
            <div className="space-y-1.5 text-xs max-h-48 overflow-y-auto">
              {announcements.map((a) => (
                <div key={a.id} className="border-b border-[rgba(165,195,205,0.08)] py-1 flex justify-between gap-2">
                  <span><strong>{a.symbol}</strong> [{a.category}] {a.title}</span>
                  {a.source_url && <a href={a.source_url} target="_blank" rel="noreferrer" className="text-sky-300 underline shrink-0">PDF</a>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* THESIS JOURNAL */}
      {tab === 'thesis' && (
        <div className={cardCls}>
          <h2 className="text-sm font-semibold text-[#eef5f7]">Trade Thesis Journal</h2>
          <form className="grid grid-cols-1 sm:grid-cols-6 gap-2" onSubmit={async (e) => {
            e.preventDefault();
            await jfetch('/api/theses', {
              method: 'POST',
              body: JSON.stringify({
                symbol: thesisForm.symbol, reason: thesisForm.reason,
                target_price: thesisForm.target_price ? Number(thesisForm.target_price) : null,
                stop_loss_price: thesisForm.stop_loss_price ? Number(thesisForm.stop_loss_price) : null,
                invalidation_condition: thesisForm.invalidation_condition,
                review_date: thesisForm.review_date || null,
              }),
            });
            setThesisForm({ symbol: 'POL', reason: '', target_price: '', stop_loss_price: '', invalidation_condition: '', review_date: '' });
            notify('ok', 'Thesis saved.'); await loadTab('thesis');
          }}>
            <input value={thesisForm.symbol} onChange={(e) => setThesisForm({ ...thesisForm, symbol: e.target.value.toUpperCase() })} placeholder="Symbol" className={inputCls} />
            <input value={thesisForm.reason} onChange={(e) => setThesisForm({ ...thesisForm, reason: e.target.value })} placeholder="Reason for buying" required className={`${inputCls} sm:col-span-2`} />
            <input value={thesisForm.target_price} onChange={(e) => setThesisForm({ ...thesisForm, target_price: e.target.value })} placeholder="Target PKR" className={inputCls} />
            <input value={thesisForm.invalidation_condition} onChange={(e) => setThesisForm({ ...thesisForm, invalidation_condition: e.target.value })} placeholder="Invalidation" className={inputCls} />
            <button type="submit" className={btnPrimary}>Save Thesis</button>
          </form>
          <div className="space-y-2 text-xs">
            {theses.length === 0 ? <div className="text-[#78909c]">No thesis entries yet.</div> : theses.map((th) => (
              <div key={th.id} className="rounded-lg border border-[rgba(165,195,205,0.12)] bg-[#08131b] p-3 flex flex-wrap justify-between gap-2">
                <div>
                  <Link to={`/stocks/${th.symbol}`} className="font-bold text-[#eef5f7] hover:text-[#48d5ad]">{th.symbol}</Link>{' '}
                  {th.needs_review && <span className="rounded bg-amber-500/20 text-amber-200 px-1.5 py-0.5 text-[10px] font-semibold">NEEDS REVIEW</span>}
                  <div className="text-[#c7d7de] mt-0.5">{th.reason}</div>
                  {th.invalidation_condition && <div className="text-[#8ca3ae]">Invalidation: {th.invalidation_condition}</div>}
                </div>
                <div className="font-mono-num text-right text-[#9cb1bb]">
                  <div>Target: {th.target_price ?? '—'}</div>
                  <div>Stop: {th.stop_loss_price ?? '—'}</div>
                  <div>Review: {th.review_date || '—'}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* CONTEXT: VALUATION + MACRO + DIVIDEND CALENDAR */}
      {tab === 'context' && (
        <div className="space-y-4">
          {valuation && !valuation.empty && (
            <div className={cardCls}>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#eef5f7]">Valuation vs. Sector &amp; Own History — {valuation.symbol}</h2>
                <button type="button" className={btnSubtle} onClick={() => void loadTab('context')}>Refresh {symbol}</button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs font-mono-num">
                <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">P/E vs Sector</div><div>{fmtNumber(valuation.pe_ratio)}x / {fmtNumber(valuation.sector_median_pe)}x</div></div>
                <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">P/E Pct Rank</div><div>{valuation.sector_pe_percentile !== null ? `${valuation.sector_pe_percentile}%` : '—'}</div></div>
                <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">DY vs Sector</div><div>{fmtNumber(valuation.dividend_yield)}% / {fmtNumber(valuation.sector_median_div_yield)}%</div></div>
                <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">Own Hist P/E</div><div>{fmtNumber(valuation.own_history_pe_median)}x ({valuation.own_history_pe_samples})</div></div>
                <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">1Y Price Pct</div><div>{valuation.price_1y_percentile !== null ? `${valuation.price_1y_percentile}%` : '—'}</div></div>
                <div className="rounded-lg bg-[#08131b] p-2.5"><div className="text-[10px] text-[#78909c]">3Y Price Pct</div><div>{valuation.price_3y_percentile !== null ? `${valuation.price_3y_percentile}%` : '—'}</div></div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className={cardCls}>
              <h2 className="text-sm font-semibold text-[#eef5f7]">Macro Series (with provenance)</h2>
              <form className="grid grid-cols-2 sm:grid-cols-5 gap-2" onSubmit={async (e) => {
                e.preventDefault();
                await jfetch('/api/macro', { method: 'POST', body: JSON.stringify({ ...macroForm, value: Number(macroForm.value) }) });
                notify('ok', 'Macro point saved.'); await loadTab('context');
              }}>
                <select value={macroForm.series_key} onChange={(e) => setMacroForm({ ...macroForm, series_key: e.target.value })} className={inputCls}>
                  {['policy_rate', 'inflation_cpi', 'usd_pkr', 'brent_oil', 'foreign_flows'].map((k) => <option key={k}>{k}</option>)}
                </select>
                <input type="date" value={macroForm.period_date} onChange={(e) => setMacroForm({ ...macroForm, period_date: e.target.value })} className={inputCls} />
                <input value={macroForm.value} onChange={(e) => setMacroForm({ ...macroForm, value: e.target.value })} placeholder="Value" className={inputCls} />
                <input value={macroForm.source} onChange={(e) => setMacroForm({ ...macroForm, source: e.target.value })} placeholder="Source" className={inputCls} />
                <button type="submit" className={btnPrimary}>Save</button>
              </form>
              {macro && (
                <div className="space-y-1.5 text-xs font-mono-num">
                  {Object.entries(macro.meta || {}).map(([k, meta]: [string, any]) => {
                    const latest = macro.latest?.[k];
                    return (
                      <div key={k} className="flex justify-between border-b border-[rgba(165,195,205,0.08)] py-1">
                        <span className="font-sans text-[#c7d7de]">{meta.label}</span>
                        <span>{latest ? `${latest.value} ${meta.unit} (${latest.period_date} · ${latest.source})` : '—'}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className={cardCls}>
              <h2 className="text-sm font-semibold text-[#eef5f7] flex items-center gap-1.5"><CalendarDays className="w-4 h-4 text-[#48d5ad]" />Dividend Calendar (After {divCal?.wht_pct ?? 15}% WHT)</h2>
              {divCal && (
                <div className="space-y-2 text-xs font-mono-num">
                  <div className="flex gap-4">
                    <span>Gross: <strong>PKR {fmtNumber(divCal.totals?.expected_gross)}</strong></span>
                    <span className="text-amber-200">Tax: PKR {fmtNumber(divCal.totals?.expected_tax)}</span>
                    <span className="text-[#48d5ad]">Net: PKR {fmtNumber(divCal.totals?.expected_net)}</span>
                  </div>
                  {(divCal.events || []).length === 0 ? <div className="font-sans text-[#78909c]">Add DIVIDEND / BOOK_CLOSURE entries in Corp Actions to populate the calendar.</div> : divCal.events.map((ev: any) => (
                    <div key={ev.id} className="flex justify-between border-b border-[rgba(165,195,205,0.08)] py-1">
                      <span>{ev.ex_date} · <strong>{ev.symbol}</strong> ({ev.dividend_per_share ?? '—'}/sh)</span>
                      <span className="text-[#48d5ad]">{ev.expected_net !== null ? `Net PKR ${fmtNumber(ev.expected_net)}` : '—'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
