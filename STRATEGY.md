# STRATEGY.md — BTC Ledger bot

## What the bot does

A dip-buying mean-reversion bot with a momentum entry and rare, patient
exits. It trades ETH, SOL and RAY against BTC on 15-minute candles,
starting from 1 BTC. Score = final BTC × (1 − worst drawdown), so the
bot must both gain and keep its equity curve shallow: small positions,
quick loss-cutting, and no churn.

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

Each buy is **25% of total holdings** (the minimum sensible tranche:
the rules force every order to be 20–100% of total holdings). A
second tranche of 25% is added if the price dips a further 0.8%
below the fast average while the first tranche is held. Maximum
exposure is therefore 50% of holdings per asset.

After any sell the asset is blocked for 4 steps; after a stop-loss
for 12 steps, so the bot does not rebuy straight into a falling
market. No entries from step 278 on (an order on the last steps
cannot fill and exit cleanly).

## Exits — rare on purpose

Every exit and re-entry pays ~0.6% in fees plus fill slippage (fills
happen at the *next* candle's open, not at the decision close), so
the bot rides its positions and exits only on:

- **Stop-loss:** close 1.5% below the volume-weighted average entry
  price. This is the main risk control: the worst loss on any one
  position is bounded, which is what keeps the worst drawdown
  shallow.
- **Staleness:** a position held 200 steps (50 hours) is closed.
  A backstop only; in practice the stop-loss fires first.
- **End of window:** everything is flattened from step 280 on, so
  no position is carried into the forced closing sale.

There is deliberately **no take-profit, no trailing stop and no
regime-switching exit**. All three were built and backtested on the
practice window plus stress windows (see below) and all three cost
more in churn and whipsaw than they saved:

- A 1.2% take-profit / reclaim exit scored 0.998 on practice (25
  trades) vs 1.031 for the patient version.
- A 0.8% trailing stop exited winners on normal 15-minute noise and
  scored 0.967–0.989.
- Regime-switching exits (tight when the close is below the slow
  average, loose above it) whipsawed badly: the close oscillates
  around the slow average, so the exit rule kept flipping — 32–35
  trades and the worst score in every window.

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
action log byte for byte).

## Backtest results

Practice window (1–4 Dec 2026, 288 steps, official `grade-local`
with the process driver — identical to the local simulator):

| | Final BTC | Worst DD | Score | Trades |
|---|---|---|---|---|
| This bot | 1.0504 | 1.86% | **1.0309** | 14 |
| Buy-and-hold (33% each) | 1.0809 | 2.45% | 1.0544 | 3 |
| Hold (no trades) | 1.0000 | 0% | 1.0000 | 0 |

Buy-and-hold wins on this one strongly trending window, as it must:
it is ~99% invested from step 0. The bot gives up some of that to
buy insurance for the windows that do not trend up. On stress
windows rebuilt from the same data (returns mirrored = steady
downtrend; drift removed = choppy flat market):

| | Downtrend score | Flat score |
|---|---|---|
| This bot | 0.945 | 0.959 |
| Buy-and-hold | 0.825 | 0.913 |
| Tight-exit variant | 0.966 | 0.956 |

The final window (11–14 Dec) is recorded after entries close, so no
strategy can be fitted to it. This bot was chosen for the best
average across the three regimes (0.978) with the shallowest
drawdowns, not for the best single-window score: it keeps ~97% of
buy-and-hold's uptrend score while losing far less when the market
turns. Parameter sensitivity is flat around the chosen values
(DIP 0.6–0.8%, momentum 0.2–0.3%, stop-loss 1.2–2.0% all score
within ~0.002 of each other on practice), so the result does not
depend on a knife-edge calibration.

## Limits respected

- One JSON line out per line in, `{"action":"hold"}` by default.
- `pct` is always the integer 25 (buy) or 100 (sell-all), inside
  the allowed 20–100.
- Nothing is written to stdout except answers; stderr is silent.
- Exits before the last line, writes nothing after stdin closes,
  and stays far inside the 300 s wall budget (the whole run takes
  ~1 s).
