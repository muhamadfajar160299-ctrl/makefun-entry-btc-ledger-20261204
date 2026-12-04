# BTC Ledger bot — dip-buy mean reversion

[![make.fun competition](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/competitions/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/muhamadfajar160299-ctrl/makefun-entry-btc-ledger-20261204/rank.svg)](https://make.fun/competitions/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/muhamadfajar160299-ctrl/makefun-entry-btc-ledger-20261204/reward.svg)](https://make.fun/competitions/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the [make.fun](https://make.fun/competitions/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) competition **BTC Ledger: Trade 14 Assets, Keep the Most BTC** ($50, 3 paid places, free entry).

The bot starts with 1 BTC of paper money and trades ETH, SOL and RAY
against BTC on 15-minute candles. Score = final BTC × (1 − worst
drawdown). It buys dips below its 3-hour average (and, when the market
grinds up with no dip to buy, on momentum above both its averages),
in two 25%-of-holdings tranches, and exits rarely — stop-loss at
−1.5% vs entry, staleness after 200 steps, or flattening from step
280. No take-profit, no trailing stop: both were tested and cost more
in churn than they saved. See [STRATEGY.md](STRATEGY.md) for the full
write-up, including backtests.

## Practice-window result (official local grader)

| Final BTC | Worst drawdown | Score | Trades |
|---|---|---|---|
| 1.0504 | 1.86% | **1.0309** | 14 (ETH 4, SOL 6, RAY 4) |

Deterministic: two executions reproduce the action log byte for
byte. Minimum bar met (≥ 1 filled trade).

## Run it

Requires Node 22. The bot reads one JSON candle line per line on
stdin and writes exactly one JSON decision line per line on stdout:

```sh
node main.ts
```

Example input line:

```json
{"asset":"ETH","t":1796084100000,"open":"27964165197","high":"27964165197","low":"27964165197","close":"27964165197","volume":"0"}
```

Example answers: `{"action":"hold"}`, `{"action":"buy","pct":25}`,
`{"action":"sell","pct":100}`.

## Files

- `main.ts` — the bot (Node 22, TypeScript as-is, no dependencies).
- `STRATEGY.md` — how the bot decides, and why.
- `LICENSE` — MIT.
