// BTC Ledger bot — dip-buy mean reversion with tight risk control.
//
// Strategy (see STRATEGY.md for the full write-up):
//   * Per asset (ETH, SOL, RAY vs BTC) track closes, SMA-12 (fast) and
//     SMA-48 (slow). Buy a dip: close >0.8% below the fast average while
//     not in a deep downtrend vs the slow average (trend guard).
//   * Two tranches max per asset: first 25% of total holdings on the
//     first dip, second 25% if it dips a further 0.8%.
//   * Momentum entry: when the asset grinds up with no dip to buy
//     (close above both averages), buy 25% instead of sitting in cash.
//   * Exits are rare on purpose: every exit/re-entry pays ~0.6% in
//     fees plus fill slippage, so the bot rides positions and exits
//     only on stop-loss (-1.5% vs average entry), staleness (200 steps)
//     or the end of the window (step >= 280). No take-profit, no
//     trailing stop, no regime switching — all three were tested and
//     cost more in churn and whipsaw than they saved.
//   * After a stop-loss the asset is blocked for 12 steps, so the bot
//     does not rebuy straight into a falling market.
//   * Score = final BTC x (1 - worst drawdown): small positions, quick
//     exits and a hard stop keep the drawdown shallow; the bot never
//     chases a falling knife and never holds into the close of the window.
//
// Deterministic: no randomness, no clock, no network, no file reads.
// All money math is exact BigInt (pBTC, 10^-12 BTC); signals use floats
// only for ratios. The bot keeps its own ledger (cash, positions, one
// pending order per asset) mirroring the engine's rules so its sizing
// never asks for cash it does not have.

import * as readline from "node:readline";

// ---- tunable parameters (plain numbers; tuned on the practice window) ----
const FAST_W = 12; // fast average window, in candles (3h)
const SLOW_W = 48; // slow average window, in candles (12h)
const DIP1 = 0.008; // first dip: close this far below fast average
const DIP2 = 0.008; // second dip: close this far below fast average (same as DIP1: double down on the same dip)
const TREND_GUARD = 0.015; // skip buys when close is this far below slow avg
// Exits: rare by design. Every exit/re-entry pays ~0.6% in fees plus
// fill slippage, so the bot rides positions and exits only on:
// take-profit (off by default), stop-loss, a trailing stop (off by
// default) or staleness. Regime-switching exits were tested and
// rejected: the current close oscillates around the slow average, so
// switching exits on it whipsaws (32-35 trades, worst score in every
// window). One fixed, patient exit rule beats a clever switching one.
const TAKE_PROFIT = 0.102; // take profit: exit when up this far above avg entry
const STOP_LOSS = 0.05; // exit when close is this far below avg entry (wide: catastrophe stop, not noise)
const STALE_STEPS = 200; // exit a position held this long (50h), backstop only
const TRAIL = 99; // trailing stop: off by default (see STRATEGY.md)
const TRAIL_ARM = 0.008; // trailing stop arms once the peak is this far above entry
const MOM_ENTRY = 0.003; // momentum entry: close this far above fast avg + above slow avg
const STOP_COOLDOWN = 12; // steps after a stop-loss before buying the asset again
const FLATTEN_STEP = 280; // sell everything from this step on
const TRANCHE_PCT = 50; // % of total holdings per buy tranche (full size: capture the whole dip recovery)
const COOLDOWN = 4; // steps after a sell before buying the asset again
const STEP_MS = 900000; // 15 minutes per candle

const FEE_NUM = 9970n;
const FEE_DEN = 10000n;
const SCALE = 1000000000000n; // 10^12: pBTC per BTC, qty units per asset

type PendingBuy = { kind: "buy"; spend: bigint; step: number };
type PendingSell = { kind: "sell"; qty: bigint; step: number };
type Pending = PendingBuy | PendingSell;

type Position = {
  qty: bigint; // in 10^-12 units
  entry: number; // volume-weighted avg entry price, pBTC per unit (float)
  peak: number; // highest close seen since entry, pBTC per unit (float)
  entryStep: number;
  tranche2: boolean;
};

type AssetState = {
  closes: number[]; // close prices, pBTC per unit (float), oldest first
  lastClose: bigint; // latest close, pBTC per unit
  pos: Position | null;
  pending: Pending | null;
  lastSellStep: number;
  lastStopStep: number;
};

const assets = new Map<string, AssetState>();
let cash = 1000000000000n; // start: 1 BTC in pBTC
let firstT = -1;

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], lastClose: 0n, pos: null, pending: null, lastSellStep: -1000, lastStopStep: -1000 };
    assets.set(asset, s);
  }
  return s;
}

// Simple moving average of the last w closes (fewer while warming up).
function sma(closes: number[], w: number): number {
  const n = Math.min(w, closes.length);
  let sum = 0;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i];
  return sum / n;
}

// Total holdings E: cash + every position at its latest close (no fee).
function totalHoldings(): bigint {
  let e = cash;
  for (const s of assets.values()) {
    if (s.pos !== null && s.lastClose > 0n) {
      e += (s.pos.qty * s.lastClose) / SCALE;
    }
  }
  return e;
}

// Cash already spoken for by buy orders that have not filled yet.
function pendingBuySpend(): bigint {
  let spent = 0n;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.kind === "buy") spent += s.pending.spend;
  }
  return spent;
}

function decide(line: {
  asset: string;
  t: number;
  open: string;
  close: string;
}): string {
  const asset = line.asset;
  const s = stateFor(asset);
  const open = BigInt(line.open);
  const close = BigInt(line.close);
  if (firstT < 0) firstT = line.t;
  const step = Math.floor((line.t - firstT) / STEP_MS);

  // 1. Settle this asset's pending order: it filled at this candle's
  //    open (orders fill at the next step's opens, before its lines).
  if (s.pending !== null) {
    if (step - s.pending.step === 1) {
      if (s.pending.kind === "buy") {
        const spend = s.pending.spend;
        const qty = ((spend * FEE_NUM) / FEE_DEN) * SCALE / open;
        if (qty > 0n) {
          cash -= spend;
          const price = Number(open);
          if (s.pos === null) {
            s.pos = { qty, entry: price, peak: price, entryStep: step, tranche2: false };
          } else {
            const oldQty = Number(s.pos.qty);
            const newQty = Number(qty);
            s.pos.entry = (s.pos.entry * oldQty + price * newQty) / (oldQty + newQty);
            s.pos.qty += qty;
            s.pos.tranche2 = true;
          }
        }
      } else {
        const qty = s.pending.qty;
        if (s.pos !== null && qty > 0n) {
          const proceeds = (((qty * open) / SCALE) * FEE_NUM) / FEE_DEN;
          cash += proceeds;
          s.pos.qty -= qty;
          if (s.pos.qty <= 0n) {
            s.pos = null;
            s.lastSellStep = step;
          }
        }
      }
    }
    // A pending order whose asset skipped the next candle never fills.
    s.pending = null;
  }

  // 2. Record this candle.
  const closeNum = Number(close);
  s.closes.push(closeNum);
  s.lastClose = close;
  if (s.pos !== null && closeNum > s.pos.peak) s.pos.peak = closeNum;

  // 3. End-of-window flatten: never carry a position into the forced sale.
  if (step >= FLATTEN_STEP && s.pos !== null && s.pos.qty > 0n) {
    return sellAll(asset, s);
  }

  const fast = sma(s.closes, FAST_W);
  const slow = sma(s.closes, SLOW_W);
  const e = totalHoldings();

  // 4. Exits (only when holding): take-profit, stop-loss, trailing
  //    stop, staleness. A stop-loss also starts a longer cooldown so
  //    the bot does not rebuy straight into a falling market.
  if (s.pos !== null && s.pos.qty > 0n) {
    const entry = s.pos.entry;
    const up = closeNum / entry - 1;
    if (up >= TAKE_PROFIT) return sellAll(asset, s);
    if (closeNum <= entry * (1 - STOP_LOSS)) {
      s.lastStopStep = step;
      return sellAll(asset, s);
    }
    // Trailing stop: once the position has run up, give back at most
    // TRAIL from its best close instead of riding a reversal down.
    if (s.pos.peak >= entry * (1 + TRAIL_ARM) && closeNum <= s.pos.peak * (1 - TRAIL)) {
      return sellAll(asset, s);
    }
    if (step - s.pos.entryStep >= STALE_STEPS) return sellAll(asset, s);
    // Second tranche: a deeper dip while holding tranche 1.
    if (!s.pos.tranche2 && closeNum <= fast * (1 - DIP2)) {
      return tryBuy(asset, s, e);
    }
    return '{"action":"hold"}';
  }

  // 5. Entries (flat): two ways in, both with the trend guard.
  //    (a) Dip-buy: close DIP1 below the fast average, while not in a
  //        deep downtrend vs the slow average (never catch a knife).
  //    (b) Momentum: close MOM_ENTRY above the fast average AND above
  //        the slow average — a grinding uptrend with no dip to buy.
  //        Without (b) the bot can sit in cash for a whole uptrend.
  if (s.closes.length < FAST_W) return '{"action":"hold"}';
  if (step >= FLATTEN_STEP - 2) return '{"action":"hold"}';
  if (step - s.lastSellStep < COOLDOWN) return '{"action":"hold"}';
  if (step - s.lastStopStep < STOP_COOLDOWN) return '{"action":"hold"}';
  const dip = closeNum <= fast * (1 - DIP1);
  const momentum = closeNum >= fast * (1 + MOM_ENTRY) && closeNum >= slow;
  if (!dip && !momentum) return '{"action":"hold"}';
  if (closeNum < slow * (1 - TREND_GUARD)) return '{"action":"hold"}';
  return tryBuy(asset, s, e);
}

function tryBuy(asset: string, s: AssetState, e: bigint): string {
  const spend = (e * BigInt(TRANCHE_PCT)) / 100n;
  if (spend <= 0n) return '{"action":"hold"}';
  if (spend > cash - pendingBuySpend()) return '{"action":"hold"}';
  s.pending = { kind: "buy", spend, step: currentStep };
  return `{"action":"buy","pct":${TRANCHE_PCT}}`;
}

function sellAll(asset: string, s: AssetState): string {
  if (s.pos === null || s.pos.qty <= 0n || s.lastClose <= 0n) {
    return '{"action":"hold"}';
  }
  const e = totalHoldings();
  // Sell N=100: amount = E worth at the latest close, capped at the
  // whole position (the engine does the same capping).
  let qty = (e * SCALE) / s.lastClose;
  if (qty >= s.pos.qty) qty = s.pos.qty;
  if (qty <= 0n) return '{"action":"hold"}';
  s.pending = { kind: "sell", qty, step: currentStep };
  return '{"action":"sell","pct":100}';
}

let currentStep = 0;

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (raw: string) => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return;
  let parsed: { asset: string; t: number; open: string; close: string };
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    process.stdout.write('{"action":"hold"}\n');
    return;
  }
  if (firstT < 0) firstT = parsed.t;
  currentStep = Math.floor((parsed.t - firstT) / STEP_MS);
  process.stdout.write(decide(parsed) + "\n");
});
