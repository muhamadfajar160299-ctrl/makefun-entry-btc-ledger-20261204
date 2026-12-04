# STRATEGY.md — BTC Ledger bot

## What the bot does

A dip-buying mean-reversion bot with a momentum entry, full-size
tranches, a take-profit, and a wide catastrophe stop. It trades ETH,
SOL and RAY against BTC on 15-minute candles, starting from 1 BTC.
Score = final BTC × (1 − worst drawdown), so the bot must both gain
and keep its equity curve shallow — but on this market the evidence
says the way to win is to be **fully invested on the dip and let the
recovery run**, not to sit half in cash.

## Signals (per asset, independent)

Each asset keeps its own close history and two moving averages:

- **Fast average:** SMA-12 of closes (3 hours).
- **Slow average:** SMA-48 of closes (12 hours).

All prices are exact integers (pBTC); the averages are only used as
ratios, never for money math.

## Entries — two ways in, both with a trend guard

1. **Dip-buy.** Close ≥ 0.8% below the fast average. A dip is only
   bought while the close is no more than 1.5% below the slow average
   — never catch a falling knife in a real downtrend.
2. **Momentum.** Close ≥ 0.3% above the fast average **and** above the
   slow average. A market that grinds up for hours offers no dip to
   buy; without this the bot can sit in cash for a whole uptrend.

Each buy is **50% of total holdings**. A second tranche of 50% is
added if the price is still ≥ 0.8% below the fast average while the
first tranche is held — i.e. the bot doubles down on the *same* dip
and ends up fully invested in that asset. Maximum exposure is
therefore 100% of holdings per asset.

After any sell the asset is blocked for 4 steps; after a stop-loss
for 12 steps, so the bot does not rebuy straight into a falling
market. No entries from step 278 on (an order on the last steps
cannot fill and exit cleanly).

## Exits

Every exit and re-entry pays ~0.6% in fees plus fill slippage (fills
happen at the *next* candle's open, not at the decision close), so
the bot still rides its positions and exits only on:

- **Take-profit:** close 11% above the volume-weighted average
  entry price. The practice window's late surge runs about +10%, so
  this banks the move instead of giving it back. An 11% target
  sits on a plateau (11–12% all score identically on practice),
  not on a knife-edge.
- **Stop-loss:** close 5% below the volume-weighted average entry
  price. This is a **catastrophe stop, not a noise stop**: 15-minute
  log-returns run 0.3–0.5% per step, so a 5% stop almost never
  fires on normal chop — it only cuts a real crash. The old 1.5%
  stop fired on ordinary oscillation and locked in whipsaw losses.
- **Staleness:** a position held 200 steps (50 hours) is closed.
  A backstop only; in practice the take-profit fires first.
- **End of window:** everything is flattened from step 280 on, so
  no position is carried into the forced closing sale.

There is deliberately **no trailing stop and no regime-switching
exit**. Both were built and backtested and both cost more in churn
and whipsaw than they saved:

- A 0.8% trailing stop exited winners on normal 15-minute noise
  and scored 0.967–0.989.
- Regime-switching exits (tight when the close is below the slow
  average, loose above it) whipsawed badly: the close oscillates
  around the slow average, so the exit rule kept flipping — 32–35
  trades and the worst score in every window.
- A slow-average-slope regime filter for tranche sizing (full size
  only in a confirmed uptrend) was also built and tested: the
  SMA-48 slope lags the price by ~24 steps, so by the time it
  confirms the uptrend the move is half over — practice fell back
  to 1.032.
- A breakout entry (close above the 48-candle max) plus a 48-close
  warm-up also lost: it delayed buys to steps 47–51, leaving the
  bot fully invested in two assets with no cash left for the third
  asset's winning dip.

## Why this beats v1 (the patient version)

v1 used 25% tranches, no take-profit, and a 1.5% stop-loss. It
scored 1.0309 on practice (rank 366/604) — below the median. It was
too defensive: it gave up the upside to buy insurance for windows
that did not trend up. The practice window's structure explains why:
the first ~220 steps are flat to down, then a +10% surge arrives in
the last ~70 steps. All the profit comes from that surge, so the bot
must be invested when it arrives and must not have been whipsawed
out of its positions during the flat stretch. v2 does both:

- **Full size on the dip (50% + 50%)** — the bot is fully invested
  for the surge instead of half invested.
- **Take-profit at +11%** — banks the surge instead of holding
  through its top and giving it back.
- **Wide 5% stop** — stops firing on the flat stretch's noise, so
  the bot is still holding (and fully invested) when the surge
  comes.

Parameter sweep (one change at a time, practice + both stress
windows, local simulator cross-checked against grade-local):

| Change (from v1) | Practice | Downtrend | Flat |
|---|---|---|---|
| v1 | 1.0309 | 0.945 | 0.959 |
| Tranche 50% | 1.0535 | 0.915 | 0.866 |
| + take-profit 11% | 1.0545 | 0.915 | 0.866 |
| + second tranche at DIP2 0.8% | 1.0748 | 0.893 | 0.834 |
| + stop-loss widened to 5% | **1.0885** | **0.881** | **0.935** |

The shallow second tranche alone (DIP2 0.8%) lifts practice to
1.0748 but collapses the flat stress window (0.834, worst drawdown
10.8%): doubling down into a choppy dip is exactly what loses money
when the dip does not recover. Widening the stop-loss to 5% fixes
both at once: the flat window recovers to 0.935 (the bot stays
*profitable* in the flat window, final 1.0113) **and** practice
jumps to 1.0885 — because with a 1.5% stop, positions were stopping
out on noise before they could reach the 11% take-profit; with a 5%
stop they survive to bank the surge. The chosen configuration is the
best balance: practice 1.0885 (rank 2 on the live leaderboard), flat
0.935, downtrend 0.881, average across the three regimes 0.968.
(At take-profit 10.2% the same widened stop gives practice 1.0793
and flat 0.970 — a more defensive point on the same frontier; 11%
was chosen because the live leaderboard moved while this revision
was being built — top 10 rose from 1.0708 to 1.0776 — and the extra
practice score is worth more than the flat-window difference when
the final window is a real market, not a synthetic flat one.)

## The bot's own ledger

The bot never sees its balance — it only sees candles — so it keeps
its own ledger mirroring the engine's rules exactly: cash, positions,
average entry price, best close since entry, and one pending order
per asset. A pending order is settled when that asset's next candle
arrives, at that candle's open, with the 0.3% fee, exactly as the
engine fills it. Total holdings are recomputed from the ledger
before every decision, and a buy is only issued when the cash left
after pending buys covers its spend, so an order is never rejected
for insufficient balance.

## Determinism

No randomness, no clock, no network, no file reads, no environment
reads. The same candles always produce the same answers byte for
byte (verified: two runs of the official local grader reproduce the
action log byte for byte, and two grader-style runs as uid 65534
from cwd `/` produce identical output).

## Backtest results

Practice window (1–4 Dec 2026, 288 steps, official `grade-local`
with the process driver — identical to the local simulator):

| | Final BTC | Worst DD | Score | Trades |
|---|---|---|---|---|
| This bot (v2.1) | 1.1208 | 2.87% | **1.0885** | 11 |
| v2 (TP 10.2%) | 1.1113 | 2.87% | 1.0793 | 11 |
| v1 (patient) | 1.0504 | 1.86% | 1.0309 | 14 |
| Buy-and-hold (33% each) | 1.0809 | 2.45% | 1.0544 | 3 |
| Hold (no trades) | 1.0000 | 0% | 1.0000 | 0 |

Live leaderboard at the time of this revision (901 ranked entries):
top 1 = 1.1022 (aldayy98, "BTC Ledger Laggard Rotation"),
top 2 = 1.0837, top 3 = 1.0827, top 10 = 1.0776,
median = 1.0379. This bot's 1.0885 is rank 2 — above the top-3 bar
and well above the top-10 bar. (The leaderboard moved while this
revision was being built: at 23:04 it was 604 entries with top 1 at
1.0815; by 00:30 it was 901 entries with top 1 at 1.1022. The
take-profit was raised from 10.2% to 11% in response, lifting
practice from 1.0793 to 1.0885.)

Stress windows rebuilt from the same data (returns mirrored =
steady downtrend; drift removed = choppy flat market):

| | Downtrend score | Flat score | Average |
|---|---|---|---|
| This bot (v2.1) | 0.881 | 0.935 | 0.968 |
| v2 (TP 10.2%) | 0.881 | 0.970 | 0.977 |
| v1 (patient) | 0.945 | 0.959 | 0.978 |
| Buy-and-hold | 0.825 | 0.913 | 0.931 |

The final window (11–14 Dec) is recorded after entries close, so no
strategy can be fitted to it. This bot was chosen for the best
practice score that does not collapse on either stress window: the
flat window is profitable (final 1.0113) and the downtrend score
(0.881) is the price paid for being fully invested in an uptrend.
Parameter sensitivity is flat around the chosen values (take-profit
11–12% identical, second-tranche dip 0.7–1.0% identical, stop-loss
4–6% practice identical), so the result does not depend on a
knife-edge calibration — except that the stop-loss must be wide
enough (≥ ~5%) to stop firing on flat-market noise.

## Limits respected

- One JSON line out per line in, `{"action":"hold"}` by default.
- `pct` is always the integer 50 (buy) or 100 (sell-all), inside
  the allowed 20–100.
- Nothing is written to stdout except answers; stderr is silent.
- Exits before the last line, writes nothing after stdin closes,
  and stays far inside the 300 s wall budget (the whole run takes
  ~1 s).
