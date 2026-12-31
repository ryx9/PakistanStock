import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, X } from 'lucide-react';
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
  | 'context'
  | 'hygiene';

async function jfetch<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
  return data as T;
}

const panelCls = 'terminal-panel p-4 space-y-3';
const inputCls = 'terminal-input h-8 px-2.5 text-[13px]';
const btnPrimary = 'terminal-btn-primary h-8 px-3 text-[13px] inline-flex items-center gap-1.5 disabled:opacity-40';
const btnSubtle = 'terminal-btn h-8 px-2.5 text-[13px] inline-flex items-center gap-1.5 disabled:opacity-40';

export function OpsPage() {
  const [tab, setTab] = useState<OpsTab>('backups');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [portfolios, setPortfolios] = useState<any[]>([]);
  const [portfolioId, setPortfolioId] = useState<number>(1);
  const [symbol, setSymbol] = useState('POL');
  const [filer, setFiler] = useState(true);

  const [backups, setBackups] = useState<any>(null);
  const [schedulerStatus, setSchedulerStatus] = useState<any>(null);
  const [schedulerRunning, setSchedulerRunning] = useState(false);
  const [corpActions, setCorpActions] = useState<any[]>([]);
  const [caApps, setCaApps] = useState<any[]>([]);
  const [caCsvText, setCaCsvText] = useState('symbol,action_type,ex_date,dividend_per_share,ratio_from,ratio_to,ratio_pct,subscription_price\n');
  const [caForm, setCaForm] = useState({ symbol: 'POL', action_type: 'DIVIDEND', ex_date: '2027-03-05', dividend_per_share: '27.5', ratio_from: '1', ratio_to: '1', ratio_pct: '10', subscription_price: '0', source: 'manual', source_url: '' });
  const [taxReport, setTaxReport] = useState<any>(null);
  const [recon, setRecon] = useState<any>(null);
  const [reconPresets, setReconPresets] = useState<Record<string, any>>({});
  const [reconPreset, setReconPreset] = useState<string>('generic');
  const [csvText, setCsvText] = useState('Date,Symbol,Type,Qty,Rate,Commission,Tax,Net\n');
  const [csvSource, setCsvSource] = useState<'broker_csv' | 'cdc_csv'>('broker_csv');
  const [fundamentals, setFundamentals] = useState<any>(null);
  const [fundCoverage, setFundCoverage] = useState<any>(null);
  const [fundCsvText, setFundCsvText] = useState('');
  const [finForm, setFinForm] = useState({ symbol: 'POL', period: 'FY26', period_type: 'annual', period_end_date: '2026-06-30', published_date: '2026-09-01', sales: '', gross_profit: '', net_profit: '', eps: '', operating_cash_flow: '', total_debt: '', equity: '', shares_outstanding: '', dividend_per_share: '', source: 'manual', source_url: '' });
  const [flagRules, setFlagRules] = useState<any[]>([]);
  const [flagResult, setFlagResult] = useState<any>(null);
  const [backtests, setBacktests] = useState<any[]>([]);
  const [btLoading, setBtLoading] = useState(false);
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
  const [valuation, setValuation] = useState<any>(null);
  const [macro, setMacro] = useState<any>(null);
  const [macroForm, setMacroForm] = useState({ series_key: 'policy_rate', period_date: '2026-12-14', value: '12.0', source: 'SBP', source_url: 'https://www.sbp.org.pk/' });
  const [divCal, setDivCal] = useState<any>(null);
  const [hygiene, setHygiene] = useState<any>(null);
  const [benchCode, setBenchCode] = useState('KSE100');
  const [benchCsv, setBenchCsv] = useState('date,close\n');
  const [delistForm, setDelistForm] = useState({ symbol: '', delisted_date: '', reason: '' });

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
      if (t === 'backups') {
        const [b, s] = await Promise.all([jfetch('/api/backups'), jfetch('/api/scheduler/status')]);
        setBackups(b);
        setSchedulerStatus(s);
      }
      if (t === 'corp_actions') {
        const [a, apps] = await Promise.all([jfetch('/api/corporate-actions'), jfetch('/api/corporate-actions/applications')]);
        setCorpActions(a.actions || []);
        setCaApps(apps.applications || []);
      }
      if (t === 'tax') setTaxReport(await jfetch(`/api/portfolios/${portfolioId}/tax-report?filer=${filer}`));
      if (t === 'reconcile') {
        const [r, p] = await Promise.all([
          jfetch(`/api/portfolios/${portfolioId}/reconcile`),
          jfetch('/api/reconcile/presets'),
        ]);
        setRecon(r);
        setReconPresets(p.presets || {});
      }
      if (t === 'fundamentals') {
        const [f, cov] = await Promise.all([
          jfetch(`/api/fundamentals/${encodeURIComponent(symbol)}`),
          jfetch('/api/fundamentals/coverage?index_tag=KSE100'),
        ]);
        setFundamentals(f);
        setFundCoverage(cov);
        if (!fundCsvText && cov?.csv_template) setFundCsvText(cov.csv_template);
      }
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
      if (t === 'hygiene') {
        setHygiene(await jfetch('/api/hygiene'));
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to load data');
    }
  };

  useEffect(() => {
    void loadTab(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, portfolioId, filer]);

  const TABS: Array<[OpsTab, string]> = [
    ['backups', 'Backups'],
    ['corp_actions', 'Corp Actions'],
    ['tax', 'Tax Lots'],
    ['reconcile', 'Reconcile'],
    ['fundamentals', 'Fundamentals'],
    ['red_flags', 'Red Flags'],
    ['backtest', 'Backtest'],
    ['alerts', 'Alerts & Filings'],
    ['thesis', 'Thesis'],
    ['context', 'Valuation & Macro'],
    ['hygiene', 'Hygiene'],
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-end gap-2 text-[13px]">
        <select value={portfolioId} onChange={(e) => setPortfolioId(Number(e.target.value))} className={inputCls}>
          {portfolios.map((p) => (
            <option key={p.id} value={p.id}>[{p.mode.toUpperCase()}] {p.name}</option>
          ))}
        </select>
        <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} className={`${inputCls} w-24 uppercase tabular-nums`} placeholder="TICKER" />
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={filer} onChange={(e) => setFiler(e.target.checked)} className="accent-[var(--ink)]" />
          ATL Filer
        </label>
      </div>

      {msg && (
        <div className="terminal-panel px-3 py-2 text-[13px] flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2">
            {msg.kind === 'err' && <AlertTriangle className="w-4 h-4 shrink-0" />}
            {msg.text}
          </span>
          <button type="button" onClick={() => setMsg(null)} aria-label="Dismiss" className="cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink)]">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap border-b border-[var(--border)] overflow-x-auto">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`h-9 px-3 text-[13px] border-b-2 cursor-pointer whitespace-nowrap ${
              tab === id
                ? 'border-[var(--ink)] text-[var(--ink)] font-semibold'
                : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'backups' && (
        <div className="space-y-4">
          <div className={panelCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold">Encrypted SQLite Backups</h2>
                <p className="text-[12px] text-[var(--ink-muted)]">
                  AES-256-CBC + PBKDF2-SHA256 using SQLite online backup API. Set <code>PSX_BACKUP_PASSPHRASE</code> in <code>.env</code>.
                </p>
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
              <div className="text-[13px] space-y-3">
                <div className="flex flex-wrap gap-4 text-[12px] text-[var(--ink-muted)]">
                  <span>Dir: <code className="text-[var(--ink)]">{backups.backup_dir}</code></span>
                  <span>Passphrase: <strong className="text-[var(--ink)]">{backups.passphrase_configured ? 'configured' : 'not set in .env'}</strong></span>
                  <span>Secondary: <code className="text-[var(--ink)]">{backups.secondary_dir || 'not configured'}</code></span>
                </div>
                <div className="overflow-x-auto">
                  <table className="terminal-table">
                    <thead>
                      <tr>
                        <th className="sticky-col text-left">File</th>
                        <th className="text-left">Created</th>
                        <th className="text-right">Size</th>
                        <th className="text-right">Tables</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(backups.backups || []).length === 0 ? (
                        <tr><td colSpan={4} className="text-center text-[var(--ink-muted)] py-4">No encrypted backups yet.</td></tr>
                      ) : (
                        backups.backups.map((b: any) => (
                          <tr key={b.filename}>
                            <td className="sticky-col font-medium tabular-nums">{b.filename}</td>
                            <td className="tabular-nums text-[var(--ink-muted)]">{b.created_at}</td>
                            <td className="text-right tabular-nums">{fmtNumber((b.encrypted_size_bytes || 0) / 1024 / 1024, 2)} MB</td>
                            <td className="text-right tabular-nums text-[var(--ink-muted)]">{Object.keys(b.table_counts || {}).length} tables</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          <div className={panelCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold">Daily Pipeline Runner</h2>
                <p className="text-[12px] text-[var(--ink-muted)]">
                  Runs backup → corporate-action scan → survivorship check → alert evaluation &amp; retries. CLI: <code>python -m pakistan_stock.scheduler</code>
                </p>
              </div>
              <button
                type="button"
                disabled={schedulerRunning}
                className={btnPrimary}
                onClick={async () => {
                  setSchedulerRunning(true);
                  try {
                    const res = await jfetch('/api/scheduler/run', {
                      method: 'POST',
                      body: JSON.stringify({ run_backup: Boolean(schedulerStatus?.backup_passphrase_configured), deliver_alerts: true }),
                    });
                    notify(res.status === 'error' ? 'err' : 'ok', `Pipeline finished with status: ${res.status}`);
                    await loadTab('backups');
                  } catch (e) {
                    notify('err', e instanceof Error ? e.message : 'Pipeline run failed');
                  } finally {
                    setSchedulerRunning(false);
                  }
                }}
              >
                {schedulerRunning ? 'Running…' : 'Run Daily Pipeline Now'}
              </button>
            </div>
            {schedulerStatus && (
              <div className="overflow-x-auto">
                <table className="terminal-table">
                  <thead>
                    <tr>
                      <th className="sticky-col text-left">Started</th>
                      <th className="text-left">Status</th>
                      <th className="text-left">Backup</th>
                      <th className="text-right">CA Detected</th>
                      <th className="text-right">Delisted Cands</th>
                      <th className="text-right">Alerts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(schedulerStatus.runs || []).length === 0 ? (
                      <tr><td colSpan={6} className="text-center text-[var(--ink-muted)] py-4">No scheduled pipeline runs recorded yet.</td></tr>
                    ) : (
                      schedulerStatus.runs.map((r: any) => {
                        const steps = r.summary?.steps || {};
                        const caCount = (steps.corporate_actions?.announcement_detected || 0) + (steps.corporate_actions?.price_jump_detected || 0);
                        return (
                          <tr key={r.id} className="tabular-nums">
                            <td className="sticky-col text-[var(--ink-muted)]">{r.started_at}</td>
                            <td className="font-semibold uppercase text-[12px]">{r.status}</td>
                            <td className="text-[12px] text-[var(--ink-muted)]">{steps.backup?.status || '—'}</td>
                            <td className="text-right">{caCount}</td>
                            <td className="text-right">{steps.survivorship?.untracked_delisted_candidates ?? '—'}</td>
                            <td className="text-right">{steps.alerts?.triggered_count ?? '—'}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'corp_actions' && (
        <div className="space-y-4">
          <div className={panelCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold">Corporate Actions</h2>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={btnSubtle} onClick={async () => {
                  try {
                    const res = await jfetch('/api/corporate-actions/scan-announcements', { method: 'POST' });
                    notify('ok', `Queued ${res.created_count ?? res.detected_count ?? 0} action(s) from announcements for review.`);
                    await loadTab('corp_actions');
                  } catch (e) { notify('err', e instanceof Error ? e.message : 'Announcement scan failed'); }
                }}>
                  Scan Announcements
                </button>
                <button type="button" className={btnSubtle} onClick={async () => {
                  try {
                    const res = await jfetch('/api/corporate-actions/detect', { method: 'POST' });
                    notify('ok', `Detected ${res.detected_count} potential raw price jumps for review.`);
                    await loadTab('corp_actions');
                  } catch (e) { notify('err', e instanceof Error ? e.message : 'Detect failed'); }
                }}>
                  Scan Price Jumps
                </button>
              </div>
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
              <table className="terminal-table">
                <thead>
                  <tr>
                    <th className="sticky-col text-left">Symbol</th>
                    <th className="text-left">Ex-Date</th>
                    <th className="text-left">Type</th>
                    <th className="text-left">Status</th>
                    <th className="text-left">Source</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {corpActions.length === 0 ? (
                    <tr><td colSpan={6} className="text-center text-[var(--ink-muted)] py-4">No corporate actions logged yet.</td></tr>
                  ) : (
                    corpActions.map((ca) => (
                      <tr key={ca.id}>
                        <td className="sticky-col font-semibold">{ca.symbol}</td>
                        <td className="tabular-nums text-[var(--ink-muted)]">{ca.ex_date}</td>
                        <td>{ca.action_type}</td>
                        <td>{ca.status}</td>
                        <td className="text-[var(--ink-muted)]">{ca.source}</td>
                        <td className="text-right space-x-1 whitespace-nowrap">
                          {ca.status === 'detected' && <button type="button" className={btnSubtle} onClick={async () => { await jfetch(`/api/corporate-actions/${ca.id}/status?status=approved`, { method: 'PATCH' }); await loadTab('corp_actions'); }}>Approve</button>}
                          {(ca.status === 'approved' || ca.status === 'applied') && <button type="button" className={btnPrimary} onClick={async () => {
                            try { await jfetch(`/api/corporate-actions/${ca.id}/apply`, { method: 'POST', body: JSON.stringify({ portfolio_id: portfolioId, subscribed: false }) }); notify('ok', 'Applied with audit trail.'); await loadTab('corp_actions'); }
                            catch (e) { notify('err', e instanceof Error ? e.message : 'Apply failed'); }
                          }}>Apply</button>}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className={panelCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold">Import Corporate Actions CSV (queued for review)</h3>
              <label className={`${btnSubtle} cursor-pointer`}>
                Upload .csv
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) setCaCsvText(await file.text());
                  }}
                />
              </label>
            </div>
            <textarea rows={3} value={caCsvText} onChange={(e) => setCaCsvText(e.target.value)} className="terminal-input w-full p-2.5 text-[12px] tabular-nums" />
            <button
              type="button"
              className={btnPrimary}
              onClick={async () => {
                try {
                  const res = await jfetch('/api/corporate-actions/import-csv', {
                    method: 'POST',
                    body: JSON.stringify({ csv_text: caCsvText, source: 'csv_import', status: 'detected' }),
                  });
                  notify('ok', `Imported ${res.inserted ?? 0} action(s) as detected (${res.errors?.length || 0} errors).`);
                  await loadTab('corp_actions');
                } catch (e) { notify('err', e instanceof Error ? e.message : 'CSV import failed'); }
              }}
            >
              Import Actions CSV
            </button>
          </div>

          {caApps.length > 0 && (
            <div className={panelCls}>
              <h3 className="text-[13px] font-semibold">Audit Trail &amp; Undo</h3>
              <div className="divide-y divide-[var(--border)]">
                {caApps.map((a) => (
                  <div key={a.id} className="flex items-center justify-between text-[13px] py-2">
                    <span>{a.symbol} {a.action_type} ({a.ex_date}) — {a.reverted_at ? `reverted ${a.reverted_at}` : `applied ${a.applied_at}`}</span>
                    {!a.reverted_at && <button type="button" className={btnSubtle} onClick={async () => { await jfetch(`/api/corporate-actions/applications/${a.id}/undo`, { method: 'POST' }); notify('ok', 'Reverted.'); await loadTab('corp_actions'); }}>Undo</button>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'tax' && taxReport && (
        <div className="space-y-4">
          <div className={panelCls}>
            <h2 className="text-[14px] font-semibold">FBR / NCCPL Capital Gains Tax Report ({filer ? 'ATL Filer' : 'Non-Filer'})</h2>
            <p className="text-[12px] text-[var(--ink-muted)]">{taxReport.config?.source_citation}</p>
            <div className="overflow-x-auto">
              <table className="terminal-table">
                <thead>
                  <tr>
                    <th className="sticky-col text-left">Tax Year</th>
                    <th className="text-right">Gains</th>
                    <th className="text-right">Losses</th>
                    <th className="text-right">Prior Loss Used</th>
                    <th className="text-right">Taxable (IRIS)</th>
                    <th className="text-right">Est. CGT</th>
                    <th className="text-right">Logged CGT</th>
                    <th className="text-right">CF Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {(taxReport.yearly_summary || []).length === 0 ? (
                    <tr><td colSpan={8} className="text-center text-[var(--ink-muted)] py-4">No disposals or dividends in this book yet.</td></tr>
                  ) : (
                    taxReport.yearly_summary.map((y: any) => (
                      <tr key={y.tax_year} className="tabular-nums">
                        <td className="sticky-col font-semibold">{y.tax_year}</td>
                        <td className="text-right text-gain">+{fmtNumber(y.gross_gains)}</td>
                        <td className="text-right text-loss">-{fmtNumber(Math.abs(y.gross_losses || 0))}</td>
                        <td className="text-right">{fmtNumber(y.prior_loss_applied)}</td>
                        <td className="text-right font-semibold">{fmtNumber(y.taxable_gain_iris)}</td>
                        <td className="text-right">{fmtNumber(y.estimated_cgt)}</td>
                        <td className="text-right">{fmtNumber(y.logged_cgt)}</td>
                        <td className="text-right text-[var(--ink-muted)]">{fmtNumber(y.carry_forward_balance)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <div className={panelCls}>
            <h3 className="text-[13px] font-semibold">Open FIFO Tax Lots ({(taxReport.open_lots || []).length})</h3>
            <div className="overflow-x-auto">
              <table className="terminal-table">
                <thead>
                  <tr>
                    <th className="sticky-col text-left">Symbol</th>
                    <th className="text-left">Acquired</th>
                    <th className="text-left">Tax Year</th>
                    <th className="text-right">Qty</th>
                    <th className="text-right">Unit Cost</th>
                    <th className="text-right">Basis</th>
                  </tr>
                </thead>
                <tbody>
                  {(taxReport.open_lots || []).map((l: any, i: number) => (
                    <tr key={i} className="tabular-nums">
                      <td className="sticky-col font-semibold">{l.symbol}</td>
                      <td className="text-[var(--ink-muted)]">{l.acq_date}</td>
                      <td>{l.tax_year_acquired}</td>
                      <td className="text-right">{l.quantity}</td>
                      <td className="text-right">{fmtNumber(l.unit_cost)}</td>
                      <td className="text-right">{fmtNumber(l.cost_basis)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'reconcile' && (
        <div className={panelCls}>
          <h2 className="text-[14px] font-semibold">Broker / CDC Statement Reconciliation</h2>
          <p className="text-[12px] text-[var(--ink-muted)]">Paste CSV from your broker or CDC. Re-importing identical rows never duplicates records.</p>
          <div className="flex flex-wrap gap-2 items-center">
            <select value={csvSource} onChange={(e) => setCsvSource(e.target.value as any)} className={inputCls}>
              <option value="broker_csv">Broker Statement CSV</option>
              <option value="cdc_csv">CDC Holding Statement CSV</option>
            </select>
            <select value={reconPreset} onChange={(e) => setReconPreset(e.target.value)} className={inputCls}>
              {Object.keys(reconPresets).length > 0 ? (
                Object.entries(reconPresets).map(([key, meta]: [string, any]) => (
                  <option key={key} value={key}>{meta.label || key}</option>
                ))
              ) : (
                <>
                  <option value="generic">Generic CSV</option>
                  <option value="akd">AKD Securities</option>
                  <option value="ktrade">KTrade</option>
                  <option value="arif_habib">Arif Habib</option>
                  <option value="js_global">JS Global</option>
                  <option value="cdc">CDC Holdings</option>
                </>
              )}
            </select>
            <label className={`${btnSubtle} cursor-pointer`}>
              Upload .csv
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) setCsvText(await file.text());
                }}
              />
            </label>
            <button type="button" className={btnPrimary} onClick={async () => {
              try {
                const res = await jfetch(`/api/portfolios/${portfolioId}/reconcile/import`, {
                  method: 'POST',
                  body: JSON.stringify({ source_type: csvSource, preset: reconPreset, filename: `${reconPreset}-${Date.now()}.csv`, csv_text: csvText }),
                });
                notify('ok', `Inserted ${res.import_result.inserted_rows}, skipped ${res.import_result.skipped_duplicates} duplicate(s).`);
                setRecon(res.reconciliation);
              } catch (e) { notify('err', e instanceof Error ? e.message : 'Import failed'); }
            }}>Import &amp; Reconcile</button>
          </div>
          <textarea rows={4} value={csvText} onChange={(e) => setCsvText(e.target.value)} className="terminal-input w-full p-2.5 text-[12px] tabular-nums" />
          {recon && (
            <div className="space-y-3 text-[13px]">
              <div className="flex flex-wrap gap-4 tabular-nums">
                <span>Rows: <strong>{recon.statement_row_count}</strong></span>
                <span>Status: <strong>{recon.reconciled ? 'RECONCILED' : 'MISMATCH / EMPTY'}</strong></span>
                <span>Fees diff: <span className={pctColorClass(recon.totals?.fees_diff)}>{fmtNumber(recon.totals?.fees_diff)}</span></span>
                <span>Div diff: <span className={pctColorClass(recon.totals?.dividend_diff)}>{fmtNumber(recon.totals?.dividend_diff)}</span></span>
                <span>Cash diff: <span className={pctColorClass(recon.totals?.cash_flow_diff)}>{fmtNumber(recon.totals?.cash_flow_diff)}</span></span>
              </div>
              <div className="overflow-x-auto">
                <table className="terminal-table">
                  <thead>
                    <tr>
                      <th className="sticky-col text-left">Symbol</th>
                      <th className="text-right">Book Qty</th>
                      <th className="text-right">Stmt Qty</th>
                      <th className="text-right">Diff</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(recon.share_comparison || []).map((r: any) => (
                      <tr key={r.symbol} className="tabular-nums">
                        <td className="sticky-col font-semibold">{r.symbol}</td>
                        <td className="text-right">{r.book_qty}</td>
                        <td className="text-right">{r.statement_qty}</td>
                        <td className={`text-right ${r.matched ? 'text-gain' : 'text-loss'}`}>{r.diff}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'fundamentals' && (
        <div className="space-y-4">
          {fundCoverage && (
            <div className={panelCls}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[14px] font-semibold">KSE-100 Fundamentals Coverage</h2>
                  <p className="text-[12px] text-[var(--ink-muted)] tabular-nums">
                    {fundCoverage.covered_count} / {fundCoverage.total_universe} covered ({fundCoverage.coverage_pct}%) · Missing values stay blank, never zero.
                  </p>
                </div>
                <button
                  type="button"
                  className={btnSubtle}
                  onClick={() => {
                    const blob = new Blob([fundCoverage.csv_template || ''], { type: 'text/csv;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'psx-fundamentals-template.csv';
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                >
                  Download CSV Template
                </button>
              </div>
              {(fundCoverage.missing_symbols || []).length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                    Missing KSE-100 Tickers (click to load)
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {fundCoverage.missing_symbols.slice(0, 40).map((sym: string) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => {
                          setSymbol(sym);
                          setFinForm({ ...finForm, symbol: sym });
                        }}
                        className="terminal-btn h-6 px-2 text-[11px] tabular-nums"
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold">Bulk CSV Import</span>
                  <label className={`${btnSubtle} cursor-pointer`}>
                    Upload .csv
                    <input
                      type="file"
                      accept=".csv,text/csv"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (file) setFundCsvText(await file.text());
                      }}
                    />
                  </label>
                </div>
                <textarea rows={3} value={fundCsvText} onChange={(e) => setFundCsvText(e.target.value)} className="terminal-input w-full p-2.5 text-[12px] tabular-nums" />
                <button
                  type="button"
                  className={btnPrimary}
                  onClick={async () => {
                    try {
                      const res = await jfetch('/api/fundamentals/import-csv', {
                        method: 'POST',
                        body: JSON.stringify({ csv_text: fundCsvText, source: 'csv_import', source_url: '' }),
                      });
                      notify('ok', `Imported ${res.inserted ?? res.saved ?? 0} row(s) (${res.errors?.length || 0} errors).`);
                      await loadTab('fundamentals');
                    } catch (e) { notify('err', e instanceof Error ? e.message : 'Fundamentals import failed'); }
                  }}
                >
                  Import Fundamentals CSV
                </button>
              </div>
            </div>
          )}

          <div className={panelCls}>
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-semibold">Versioned Fundamentals ({symbol})</h2>
            <button type="button" className={btnSubtle} onClick={() => void loadTab('fundamentals')}>Load {symbol}</button>
          </div>
          <p className="text-[12px] text-[var(--ink-muted)]">
            <code>psxdata.fundamentals()</code> currently returns empty on PSX public endpoints; enter filings manually or via CSV. Restatements save as new versions.
          </p>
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
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-x-5 gap-y-2 text-[13px] tabular-nums">
              <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">ROE %</div><div>{fmtNumber(fundamentals.metrics.roe_pct)}%</div></div>
              <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">Cash Conv %</div><div>{fundamentals.is_financial_firm ? 'N/A (bank)' : fmtNumber(fundamentals.metrics.cash_conversion_pct)}</div></div>
              <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">Debt / Equity</div><div>{fundamentals.is_financial_firm ? 'N/A (bank)' : fmtNumber(fundamentals.metrics.leverage_debt_to_equity)}</div></div>
              <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">P/E · P/B</div><div>{fmtNumber(fundamentals.metrics.pe_ratio)} · {fundamentals.metrics.negative_equity ? 'Neg Eq' : fmtNumber(fundamentals.metrics.pb_ratio)}</div></div>
              <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">Versions</div><div>{fundamentals.versions_count}</div></div>
            </div>
          ) : (
            <div className="text-[13px] text-[var(--ink-muted)]">No fundamental filings entered yet for {symbol}.</div>
          )}
          </div>
        </div>
      )}

      {tab === 'red_flags' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className={panelCls}>
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold">Red Flag Check — {symbol}</h2>
              <button type="button" className={btnSubtle} onClick={() => void loadTab('red_flags')}>Re-check</button>
            </div>
            {flagResult && (
              <div className="space-y-2 text-[13px]">
                <div>Status: <strong>{flagResult.excluded ? 'EXCLUDED' : flagResult.flag_count ? `${flagResult.flag_count} WARNING(S)` : 'CLEAN'}</strong></div>
                {(flagResult.flags || []).map((f: any) => (
                  <div key={f.flag_key} className="border-t border-[var(--border)] pt-2 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">{f.label} ({f.action})</div>
                      <div className="text-[12px] text-[var(--ink-muted)]">{f.evidence}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className={panelCls}>
            <h2 className="text-[14px] font-semibold">Configurable Thresholds</h2>
            <div className="divide-y divide-[var(--border)] text-[13px]">
              {flagRules.map((r) => (
                <div key={r.flag_key} className="flex items-center justify-between gap-2 py-2">
                  <span className="truncate">{r.label}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="tabular-nums text-[var(--ink-muted)]">{r.threshold}</span>
                    <select value={r.action} onChange={async (e) => {
                      await jfetch(`/api/red-flags/rules/${r.flag_key}`, { method: 'PATCH', body: JSON.stringify({ action: e.target.value }) });
                      await loadTab('red_flags');
                    }} className={`${inputCls} h-7 text-[12px]`}>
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

      {tab === 'backtest' && (
        <div className={panelCls}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold">Walk-Forward Strategy Backtest</h2>
              <p className="text-[12px] text-[var(--ink-muted)]">Includes 0.15% brokerage/leg, 15% CGT, 5% liquidity cap, circuit-breaker locks, split-adjusted series, and 70/30 OOS split.</p>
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
                <table className="terminal-table">
                  <thead>
                    <tr>
                      <th className="sticky-col text-left">Strategy</th>
                      <th className="text-right">Full %</th>
                      <th className="text-right">KSE100 %</th>
                      <th className="text-right">In-Sample %</th>
                      <th className="text-right">OOS %</th>
                      <th className="text-right">Max DD %</th>
                      <th className="text-right">Turnover %</th>
                      <th className="text-right">Fees+CGT</th>
                      <th className="text-right">Circuit Skips</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backtests.map((b) => (
                      <tr key={b.strategy} className="tabular-nums">
                        <td className="sticky-col font-semibold">{b.strategy_label || b.strategy}</td>
                        <td className={`text-right ${pctColorClass(b.full?.return_pct)}`}>{fmtPercent(b.full?.return_pct)}</td>
                        <td className={`text-right ${pctColorClass(b.full?.kse100_return_pct)}`}>{fmtPercent(b.full?.kse100_return_pct)}</td>
                        <td className={`text-right ${pctColorClass(b.in_sample?.return_pct)}`}>{fmtPercent(b.in_sample?.return_pct)}</td>
                        <td className={`text-right ${pctColorClass(b.out_of_sample?.return_pct)}`}>{fmtPercent(b.out_of_sample?.return_pct)}</td>
                        <td className="text-right text-loss">{fmtPercent(b.full?.max_drawdown_pct)}</td>
                        <td className="text-right">{fmtNumber(b.turnover_pct, 0)}%</td>
                        <td className="text-right">{fmtNumber((b.total_fees || 0) + (b.total_cgt || 0))}</td>
                        <td className="text-right">{b.circuit_breaker_skips}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                {backtests[0]?.survivorship_caveat}
              </p>
            </>
          )}
        </div>
      )}

      {tab === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className={panelCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold">Alerts &amp; Delivery History</h2>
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
            <div className="text-[12px] text-[var(--ink-muted)] tabular-nums">
              Active rules: {alertRules.length} · Events: {alertEvents.length}
              {riskSettings && ` · Limits: stock ${riskSettings.max_stock_weight_pct}%, sector ${riskSettings.max_sector_weight_pct}%, risk ${riskSettings.max_risk_per_trade_pct}%, exit ≤ ${riskSettings.max_days_to_exit}d`}
            </div>
            <div className="divide-y divide-[var(--border)] text-[13px] max-h-56 overflow-y-auto">
              {alertEvents.map((ev) => (
                <div key={ev.id} className="py-1.5 flex justify-between gap-2">
                  <span>{ev.message}</span>
                  <span className="text-[11px] uppercase text-[var(--ink-muted)]">{ev.delivery_status}</span>
                </div>
              ))}
            </div>
          </div>

          <div className={panelCls}>
            <h2 className="text-[14px] font-semibold">Announcements &amp; Watchlist</h2>
            <form className="flex gap-2" onSubmit={async (e) => {
              e.preventDefault();
              if (!watchSym.trim()) return;
              await jfetch('/api/watchlist', { method: 'POST', body: JSON.stringify({ symbol: watchSym }) });
              setWatchSym(''); await loadTab('alerts');
            }}>
              <input value={watchSym} onChange={(e) => setWatchSym(e.target.value.toUpperCase())} placeholder="Add watchlist symbol…" className={`${inputCls} flex-1`} />
              <button type="submit" className={btnSubtle}>Watch</button>
            </form>
            <div className="flex flex-wrap gap-1.5">
              {watchlist.map((w) => (
                <span key={w.symbol} className="border border-[var(--border)] rounded px-2 py-0.5 text-[12px] tabular-nums">{w.symbol}</span>
              ))}
            </div>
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
            <div className="divide-y divide-[var(--border)] text-[13px] max-h-48 overflow-y-auto">
              {announcements.map((a) => (
                <div key={a.id} className="py-1.5 flex justify-between gap-2">
                  <span><strong>{a.symbol}</strong> [{a.category}] {a.title}</span>
                  {a.source_url && <a href={a.source_url} target="_blank" rel="noreferrer" className="terminal-link shrink-0">PDF</a>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'thesis' && (
        <div className={panelCls}>
          <h2 className="text-[14px] font-semibold">Trade Thesis Journal</h2>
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
          <div className="divide-y divide-[var(--border)] text-[13px]">
            {theses.length === 0 ? (
              <div className="text-[var(--ink-muted)] py-3">No thesis entries yet.</div>
            ) : (
              theses.map((th) => (
                <div key={th.id} className="py-3 flex flex-wrap justify-between gap-2">
                  <div>
                    <Link to={`/stocks/${th.symbol}`} className="terminal-link font-semibold">{th.symbol}</Link>{' '}
                    {th.needs_review && <span className="border border-[var(--border)] rounded px-1.5 py-0.5 text-[11px] font-medium ml-1">Needs review</span>}
                    <div className="mt-0.5">{th.reason}</div>
                    {th.invalidation_condition && <div className="text-[12px] text-[var(--ink-muted)]">Invalidation: {th.invalidation_condition}</div>}
                  </div>
                  <div className="tabular-nums text-right text-[12px] text-[var(--ink-muted)]">
                    <div>Target: {th.target_price ?? '—'}</div>
                    <div>Stop: {th.stop_loss_price ?? '—'}</div>
                    <div>Review: {th.review_date || '—'}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'context' && (
        <div className="space-y-4">
          {valuation && !valuation.empty && (
            <div className={panelCls}>
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold">Valuation vs. Sector &amp; History — {valuation.symbol}</h2>
                <button type="button" className={btnSubtle} onClick={() => void loadTab('context')}>Refresh {symbol}</button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-x-5 gap-y-2 text-[13px] tabular-nums">
                <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">P/E vs Sector</div><div>{fmtNumber(valuation.pe_ratio)}x / {fmtNumber(valuation.sector_median_pe)}x</div></div>
                <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">P/E Pct</div><div>{valuation.sector_pe_percentile !== null ? `${valuation.sector_pe_percentile}%` : '—'}</div></div>
                <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">DY vs Sector</div><div>{fmtNumber(valuation.dividend_yield)}% / {fmtNumber(valuation.sector_median_div_yield)}%</div></div>
                <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">Own Hist P/E</div><div>{fmtNumber(valuation.own_history_pe_median)}x ({valuation.own_history_pe_samples})</div></div>
                <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">1Y Price Pct</div><div>{valuation.price_1y_percentile !== null ? `${valuation.price_1y_percentile}%` : '—'}</div></div>
                <div className="py-2 border-b border-[var(--border)]"><div className="text-[11px] text-[var(--ink-muted)]">3Y Price Pct</div><div>{valuation.price_3y_percentile !== null ? `${valuation.price_3y_percentile}%` : '—'}</div></div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className={panelCls}>
              <h2 className="text-[14px] font-semibold">Macro Series (with provenance)</h2>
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
                <div className="divide-y divide-[var(--border)] text-[13px] tabular-nums">
                  {Object.entries(macro.meta || {}).map(([k, meta]: [string, any]) => {
                    const latest = macro.latest?.[k];
                    return (
                      <div key={k} className="flex justify-between py-1.5">
                        <span className="text-[var(--ink-muted)]">{meta.label}</span>
                        <span>{latest ? `${latest.value} ${meta.unit} (${latest.period_date} · ${latest.source})` : '—'}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className={panelCls}>
              <h2 className="text-[14px] font-semibold">Dividend Calendar (After {divCal?.wht_pct ?? 15}% WHT)</h2>
              {divCal && (
                <div className="space-y-2 text-[13px] tabular-nums">
                  <div className="flex flex-wrap gap-4">
                    <span>Gross: <strong>PKR {fmtNumber(divCal.totals?.expected_gross)}</strong></span>
                    <span className="text-[var(--ink-muted)]">Tax: PKR {fmtNumber(divCal.totals?.expected_tax)}</span>
                    <span className="text-gain">Net: PKR {fmtNumber(divCal.totals?.expected_net)}</span>
                  </div>
                  {(divCal.events || []).length === 0 ? (
                    <div className="text-[var(--ink-muted)]">Add DIVIDEND / BOOK_CLOSURE entries in Corp Actions to populate.</div>
                  ) : (
                    <div className="divide-y divide-[var(--border)]">
                      {divCal.events.map((ev: any) => (
                        <div key={ev.id} className="flex justify-between py-1.5">
                          <span>{ev.ex_date} · <strong>{ev.symbol}</strong> ({ev.dividend_per_share ?? '—'}/sh)</span>
                          <span className="text-gain">{ev.expected_net !== null ? `Net PKR ${fmtNumber(ev.expected_net)}` : '—'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'hygiene' && (
        <div className="space-y-4">
          <div className={panelCls}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold">Survivorship &amp; Delisted Symbols</h2>
                <p className="text-[12px] text-[var(--ink-muted)]">
                  Keep historical price rows for delisted stocks so backtests stay honest. Tracked delisted: <strong>{hygiene?.delisted_count ?? 0}</strong>
                </p>
              </div>
              <button type="button" className={btnSubtle} onClick={() => void loadTab('hygiene')}>Refresh</button>
            </div>
            <form
              className="grid grid-cols-1 sm:grid-cols-4 gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!delistForm.symbol.trim()) return;
                try {
                  await jfetch('/api/hygiene/delisted', {
                    method: 'POST',
                    body: JSON.stringify({
                      symbol: delistForm.symbol.trim().toUpperCase(),
                      delisted_date: delistForm.delisted_date || null,
                      reason: delistForm.reason,
                    }),
                  });
                  setDelistForm({ symbol: '', delisted_date: '', reason: '' });
                  notify('ok', 'Marked symbol as delisted.');
                  await loadTab('hygiene');
                } catch (err) { notify('err', err instanceof Error ? err.message : 'Failed'); }
              }}
            >
              <input value={delistForm.symbol} onChange={(e) => setDelistForm({ ...delistForm, symbol: e.target.value.toUpperCase() })} placeholder="Symbol" className={inputCls} />
              <input type="date" value={delistForm.delisted_date} onChange={(e) => setDelistForm({ ...delistForm, delisted_date: e.target.value })} className={inputCls} />
              <input value={delistForm.reason} onChange={(e) => setDelistForm({ ...delistForm, reason: e.target.value })} placeholder="Reason (optional)" className={inputCls} />
              <button type="submit" className={btnPrimary}>Mark Delisted</button>
            </form>
            {(hygiene?.candidates || []).length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">Untracked Delisted Candidates</div>
                <div className="divide-y divide-[var(--border)] text-[13px]">
                  {hygiene.candidates.map((c: any) => (
                    <div key={c.symbol} className="py-1.5 flex items-center justify-between gap-2 tabular-nums">
                      <span><strong>{c.symbol}</strong> — last price {c.last_seen_date || c.last_date || '—'} ({c.saved_sessions ?? 0} sessions)</span>
                      <button
                        type="button"
                        className={btnSubtle}
                        onClick={async () => {
                          await jfetch('/api/hygiene/delisted', {
                            method: 'POST',
                            body: JSON.stringify({ symbol: c.symbol, delisted_date: c.last_seen_date || c.last_date || null, reason: 'removed_from_directory' }),
                          });
                          notify('ok', `Tracked ${c.symbol} as delisted.`);
                          await loadTab('hygiene');
                        }}
                      >
                        Mark Delisted
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {(hygiene?.delisted || []).length > 0 && (
              <div className="overflow-x-auto">
                <table className="terminal-table">
                  <thead>
                    <tr>
                      <th className="sticky-col text-left">Symbol</th>
                      <th className="text-left">Delisted</th>
                      <th className="text-left">Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hygiene.delisted.map((d: any) => (
                      <tr key={d.symbol} className="tabular-nums">
                        <td className="sticky-col font-semibold">{d.symbol}</td>
                        <td className="text-[var(--ink-muted)]">{d.delisted_date || '—'}</td>
                        <td className="text-[var(--ink-muted)]">{d.reason || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={panelCls}>
            <h2 className="text-[14px] font-semibold">Benchmark Index Series</h2>
            <p className="text-[12px] text-[var(--ink-muted)]">Import daily closes (CSV columns: <code>date,close</code>) for honest alpha comparisons.</p>
            <div className="flex flex-wrap items-center gap-2">
              <select value={benchCode} onChange={(e) => setBenchCode(e.target.value)} className={inputCls}>
                <option value="KSE100">KSE100</option>
                <option value="KMI30">KMI30</option>
                <option value="KSE30">KSE30</option>
              </select>
              <label className={`${btnSubtle} cursor-pointer`}>
                Upload .csv
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) setBenchCsv(await file.text());
                  }}
                />
              </label>
              <button
                type="button"
                className={btnPrimary}
                onClick={async () => {
                  try {
                    const res = await jfetch('/api/hygiene/benchmarks/import', {
                      method: 'POST',
                      body: JSON.stringify({ index_code: benchCode, csv_text: benchCsv, source: 'csv_import' }),
                    });
                    notify('ok', `Imported ${res.inserted} ${benchCode} rows (${res.errors?.length || 0} errors).`);
                    await loadTab('hygiene');
                  } catch (err) { notify('err', err instanceof Error ? err.message : 'Import failed'); }
                }}
              >
                Import Benchmark CSV
              </button>
            </div>
            <textarea rows={3} value={benchCsv} onChange={(e) => setBenchCsv(e.target.value)} className="terminal-input w-full p-2.5 text-[12px] tabular-nums" />
            <div className="overflow-x-auto">
              <table className="terminal-table">
                <thead>
                  <tr>
                    <th className="sticky-col text-left">Index</th>
                    <th className="text-right">Sessions</th>
                    <th className="text-left">First Date</th>
                    <th className="text-left">Latest Date</th>
                  </tr>
                </thead>
                <tbody>
                  {(hygiene?.benchmarks || []).length === 0 ? (
                    <tr><td colSpan={4} className="text-center text-[var(--ink-muted)] py-4">No benchmark closes imported yet.</td></tr>
                  ) : (
                    hygiene.benchmarks.map((b: any) => (
                      <tr key={b.index_code} className="tabular-nums">
                        <td className="sticky-col font-semibold">{b.index_code}</td>
                        <td className="text-right">{b.sessions}</td>
                        <td className="text-[var(--ink-muted)]">{b.first_date}</td>
                        <td className="text-[var(--ink-muted)]">{b.latest_date}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
