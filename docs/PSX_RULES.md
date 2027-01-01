# Pakistan Stock Exchange (PSX) Market Rules & Screening Playbook

A grounded, deterministic rulebook tailored to PSX market structure, regulations, and sector realities. These rules are directly encoded into `pakistan_stock/rankings.py`, `pakistan_stock/red_flags.py`, `pakistan_stock/news.py`, and the AI Analyst agent.

---

## 1. Exchange Mechanics & Hard Exclusions

1. **Circuit Breakers & Upper/Lower Locks (PSX Reg 19.3)**
   - Daily price band is **±10% or Re. 1/- from LDCP, whichever is higher** (stocks below PKR 10 effectively have wider percentage swings, e.g., ±20% at PKR 5).
   - **Rule:** Exclude sub-PKR 5 penny stocks (`price < 5.0`) and flag/penalize counters with repeated **upper-lock closes (≥ +9.5% daily jump)** on low free float — a classic PSX operator-pump signature.
   - Market-wide index halts trigger on sharp **KSE-30** moves (±5%).

2. **T+1 Settlement Cycle**
   - Ready-market trades clear and settle on **T+1** (next official business day). Factor settlement timing into dividend book-closure cutoffs (must hold before **ex-date**) and liquidity exits.

3. **Non-Compliant / Defaulter Segment (PSX Reg 5.11.1)**
   - Counters flagged `NC` / Defaulter (missed AGMs, missing accounts, unpaid fees, license revocation, winding-up) are **hard-excluded** from investment picks.

4. **Liquidity & Free-Float Reality (KSE-100 Methodology)**
   - KSE-100 uses **free-float market cap** (excluding sponsor/government/locked shares) with 1 leader per eligible sector + next 64 largest free-float caps, recomposed semi-annually.
   - **Rule:** Require real order-book depth (`>= 10k` avg daily volume and `>= PKR 250k` 30D daily turnover for full board), plus estimate **days to exit** at conservative volume participation (default 10% of 30D average volume).

5. **Corporate Actions & Split Integrity**
   - Never drop genuine compounders just because of a split or bonus issue. Compute **split/bonus-adjusted price series** from approved `corporate_actions` before computing returns, drawdowns, moving averages, and volatility. Only exclude *unexplained* raw jumps (`> 40%`) that have no approved corporate action on record.

---

## 2. Finding Real PSX Winners (Deterministic Scoring Rules)

1. **Sector-Relative Valuation (Fix Bank P/E Skew)**
   - Commercial Banks routinely trade at `3–5x` P/E while Pharma, Tech, and Consumer leaders trade at `10–18x`. Ranking purely by raw market-wide P/E crowds out non-bank winners.
   - **Rule:** Score Valuation **50% relative to the stock's own sector peers** and **50% market-wide**, rewarding companies trading cheaply relative to their sector without falling into negative-earnings traps.

2. **Circular Debt & Cash-Flow Reality Check**
   - Pakistan's power and energy chain (IPPs, gas utilities, E&Ps like OGDC/PPL) suffers from recurring **circular debt (~PKR 1.7T+)**. Accounting EPS can look huge while receivables pile up and cash never arrives.
   - **Rule:** When fundamental filings exist for non-financial firms, reward **Cash Conversion (`OCF / Net Profit >= 70%`)**, strong **ROE**, and low **Debt/Equity**; penalize negative cash conversion or declining earnings consistency. Handle **Commercial Banks / Insurance / NBFCs** separately (do not penalize them on OCF or Debt/Equity).

3. **Skip-Month Momentum (`12-1M` & `6-1M`) + Accumulation**
   - Raw 1M spikes often mean-revert on PSX.
   - **Rule:** Anchor momentum on **12-1M** (1Y return minus the last 1M) and **6-1M**, blended with 3M/6M/1Y consistency (positive months ratio) and **20D Up/Down Volume Ratio** (volume on green closes vs. red closes) to confirm institutional accumulation.

4. **Red-Flag Gating**
   - Any stock triggering a user-configured `exclude` red flag (`repeated_losses`, `extreme_pb`, `low_free_float`, `repeated_upper_locks`, `insider_selling`, `auditor_qualification`, `unusual_movement`, `regulatory_non_compliance`) is **removed from `/picks`**.
   - `warn` flags remain visible with evidence and apply a transparent score penalty (`-4 pts` per warning, capped at `-12 pts`).

5. **Entry Setup & Risk Levels ("Good Stock, Bad Entry" Guard)**
   - A #1 rank at RSI 82 stretched 15% above SMA-20 is a *watchlist* stock, not an immediate chase.
   - **Rule:** Classify every pick into a deterministic setup:
     - **Pullback to Support:** Uptrend (`price > SMA-50 > SMA-200`), RSI `40–62`, price within `-2%` to `+4%` of `SMA-20` or `SMA-50`.
     - **Base Breakout:** Near 52W high (within `10%`), constructive RSI `52–72`, `20D Up/Down Vol >= 1.25x` or volume expansion (`vol20 / vol60 >= 1.15`).
     - **Value Rebound:** Strong value/income score (`>= 65`), above `SMA-200`, cool RSI (`<= 48`).
     - **Extended / Wait:** RSI `>= 72` or price `> 8%` above `SMA-20` — wait for pullback.
   - Compute deterministic **Entry Zone**, **Swing-Low / 2×ATR Stop Reference**, and **Reward-to-Risk Ratio** (to 52W high or +15% reference target).

---

## 3. PSX Sector Macro Playbook

| Macro Variable | Primary Tailwind Sectors | Primary Headwind / Watch Sectors |
| :--- | :--- | :--- |
| **SBP Policy Rate Falling** | Cement, Autos, Steel, Textiles, Pharma, Real Estate/REITs (lower finance cost, equity re-rating) | Commercial Banks (gradual NIM compression after initial bond gains) |
| **USD / PKR Rising (Rupee Weakness)** | Oil & Gas Exploration (E&P), Technology & Software Exporters, Export Textiles | Autos (CKD imports), Pharma (API imports), OMCs/Refineries (FX losses) |
| **Brent Oil Rising** | Oil & Gas Exploration (`POL`, `OGDC`, `PPL`, `MARI`) | Power, Transport, Cement/Industrials (energy costs), External Account |
| **Circular Debt Resolution / Gas Tariff Reform** | E&P (`OGDC`, `PPL`), Gas Utilities (`SNGP`, `SSGC`), Power (`HUBC`) | Industrial gas users (margin squeeze if feedstock rises) |
| **IMF Program / Fiscal & External Stability** | Broad KSE-100 re-rating, Banks, Construction/PSDP (Cement) | Watch FBR tax changes in May–June Federal Budget |

---

## 4. Catalysts & Governance Signals to Monitor

- **PSX Reg 5.6.4 Insider Disclosures:** Director/CEO/Sponsor open-market buying (reported within 7 days to PUCARS) is a strong conviction signal; cluster selling is a caution.
- **High-Frequency Monthly Data:** APCMA (cement despatches), NFDC (urea/DAP offtake), OCAC (POL sales), PAMA (auto sales), and SBP (policy rate, CPI, FX reserves, remittances).
- **Results Calendar:** Most PSX corporates have a **June 30** fiscal year-end (major annual results & final payouts in **Aug–Oct**); Commercial Banks and Fertilizers mostly follow **December 31** (annual results & payouts in **Feb–Mar**).
